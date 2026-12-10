// 資料層:Neon Postgres(有 DATABASE_URL 時)或檔案(退回模式)。
// 設計:啟動時把資料載入記憶體,讀取同步;寫入時先更新記憶體再寫回資料庫(write-through)。
const fs = require('fs');
const path = require('path');

const URL_ = process.env.DATABASE_URL || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'storage');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const CONTENT_DIR = path.join(DATA_DIR, 'content');
const BACKUP_DIR = path.join(DATA_DIR, 'content-backups');

const cache = { users: {}, content: {} };
let q = null;            // (text, params) => Promise<rows[]>
let mode = 'file';
let writeChain = Promise.resolve();   // 讓寫入依序執行,避免競態

async function connect() {
  if (!URL_) return null;
  // 有些主機只放行 80/443/8080(例如 Hugging Face Spaces),5432 一定連不上:
  // 設 DB_FORCE_HTTP=1 直接走 Neon HTTPS 驅動,省下每次啟動 8 秒的連線等待。
  // 其他環境優先用標準 pg,連不上再退回 Neon 的 HTTPS 驅動。
  if (process.env.DB_FORCE_HTTP === '1') {
    console.log('[db] DB_FORCE_HTTP=1,直接使用 Neon HTTPS 驅動');
  } else {
    try {
      const { Pool } = require('pg');
      const u = new URL(URL_);
      u.searchParams.delete('channel_binding'); u.searchParams.delete('sslmode');
      const pool = new Pool({ connectionString: u.toString(), ssl: { rejectUnauthorized: true }, max: 5, connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000 });
      pool.on('error', (e) => console.error('[db] pool error:', e.message));
      await pool.query('select 1');
      mode = 'postgres';
      return async (text, params) => (await pool.query(text, params)).rows;
    } catch (e) {
      console.warn('[db] pg 直連失敗(' + (e.code || e.message) + '),改用 Neon HTTPS 驅動');
    }
  }
  const { neon } = require('@neondatabase/serverless');
  const sql = neon(URL_);
  await sql.query('select 1');
  mode = 'neon-http';
  return async (text, params) => sql.query(text, params);
}

const SCHEMA = [
  `create table if not exists users (
     id text primary key, username text not null, global_name text, avatar text,
     in_guild boolean not null default false, nick text, roles jsonb not null default '[]',
     bound_at timestamptz not null default now(), last_login timestamptz not null default now())`,
  `create table if not exists content (
     name text primary key, data jsonb not null, updated_at timestamptz not null default now())`,
  `create table if not exists content_backups (
     id bigserial primary key, name text not null, data jsonb not null, created_at timestamptz not null default now())`,
  `create index if not exists content_backups_name_idx on content_backups (name, created_at desc)`,
];

const rowToUser = (r) => ({
  id: r.id, username: r.username, globalName: r.global_name, avatar: r.avatar, inGuild: r.in_guild, nick: r.nick,
  roles: r.roles || [], boundAt: new Date(r.bound_at).toISOString(), lastLogin: new Date(r.last_login).toISOString(),
});

function readFileStore() {
  try { cache.users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')).users || {}; } catch {}
  try { for (const f of fs.readdirSync(CONTENT_DIR)) if (f.endsWith('.json')) cache.content[f] = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, f), 'utf8')); } catch {}
}

async function init() {
  q = await connect();
  if (!q) {
    fs.mkdirSync(CONTENT_DIR, { recursive: true }); fs.mkdirSync(BACKUP_DIR, { recursive: true });
    readFileStore();
    console.warn('[db] 未設定 DATABASE_URL,使用檔案儲存(Render 重啟後會消失)');
    return { mode };
  }
  for (const s of SCHEMA) await q(s);
  // 一次性遷移:資料庫是空的、而本機檔案有資料時,匯入檔案內容
  const hasUsers = (await q('select 1 from users limit 1')).length > 0;
  const hasContent = (await q('select 1 from content limit 1')).length > 0;
  if (!hasUsers || !hasContent) {
    const prevUsers = cache.users, prevContent = cache.content; cache.users = {}; cache.content = {};
    readFileStore();
    if (!hasUsers) for (const u of Object.values(cache.users)) await upsertUserDb(u);
    if (!hasContent) for (const [n, d] of Object.entries(cache.content)) await q('insert into content(name,data) values($1,$2) on conflict do nothing', [n, JSON.stringify(d)]);
    cache.users = prevUsers; cache.content = prevContent;
  }
  cache.users = {}; cache.content = {};
  for (const r of await q('select * from users')) cache.users[r.id] = rowToUser(r);
  for (const r of await q('select name, data from content')) cache.content[r.name] = r.data;
  console.log(`[db] 已連線(${mode}):${Object.keys(cache.users).length} 位用戶、${Object.keys(cache.content).length} 份已編輯內容`);
  return { mode };
}

const enqueue = (fn) => { writeChain = writeChain.then(fn).catch((e) => console.error('[db] 寫入失敗:', e.message)); return writeChain; };

async function upsertUserDb(u) {
  await q(`insert into users(id,username,global_name,avatar,in_guild,nick,roles,bound_at,last_login) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
    on conflict (id) do update set username=excluded.username, global_name=excluded.global_name, avatar=excluded.avatar,
      in_guild=excluded.in_guild, nick=excluded.nick, roles=excluded.roles, last_login=excluded.last_login`,
    [u.id, u.username, u.globalName, u.avatar, !!u.inGuild, u.nick, JSON.stringify(u.roles || []), u.boundAt, u.lastLogin]);
}

// ---- 用戶 ----
const getUser = (id) => cache.users[id] || null;
const allUsers = () => Object.values(cache.users);
function saveUser(u) {
  cache.users[u.id] = u;
  if (q) return enqueue(() => upsertUserDb(u));
  return enqueue(async () => { fs.mkdirSync(DATA_DIR, { recursive: true }); const t = USERS_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify({ users: cache.users }, null, 2)); fs.renameSync(t, USERS_FILE); });
}
function deleteUser(id) {
  delete cache.users[id];
  if (q) return enqueue(() => q('delete from users where id=$1', [id]));
  return enqueue(async () => { const t = USERS_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify({ users: cache.users }, null, 2)); fs.renameSync(t, USERS_FILE); });
}

// ---- 網站內容(後台編輯版;沒有就回 undefined,由呼叫端用倉庫預設) ----
// 高頻寫入且可重建的狀態檔(用量計數、審核統計、對話記憶):每次寫入都備份舊版,一天就累積數百筆、
// 長期會吃掉免費資料庫的容量,而且沒有人會想還原「昨天第 237 次的用量數字」,所以略過備份。
const NO_BACKUP = new Set(['ai_usage.json', 'ai_moderation.json', 'ai_memory.json']);
const getEdited = (name) => cache.content[name];
const isEdited = (name) => Object.prototype.hasOwnProperty.call(cache.content, name);
function saveContent(name, data) {
  const prev = cache.content[name];
  cache.content[name] = data;
  if (q) return enqueue(async () => {
    if (prev !== undefined && !NO_BACKUP.has(name)) await q('insert into content_backups(name,data) values($1,$2)', [name, JSON.stringify(prev)]);
    await q(`insert into content(name,data,updated_at) values($1,$2,now()) on conflict (name) do update set data=excluded.data, updated_at=now()`, [name, JSON.stringify(data)]);
  });
  return enqueue(async () => {
    if (prev !== undefined && !NO_BACKUP.has(name)) fs.writeFileSync(path.join(BACKUP_DIR, `${Date.now()}-${name}`), JSON.stringify(prev, null, 2));
    const f = path.join(CONTENT_DIR, name), t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(data, null, 2)); fs.renameSync(t, f);
  });
}
function resetContent(name) {
  const prev = cache.content[name]; delete cache.content[name];
  if (q) return enqueue(async () => {
    if (prev !== undefined) await q('insert into content_backups(name,data) values($1,$2)', [name, JSON.stringify(prev)]);
    await q('delete from content where name=$1', [name]);
  });
  return enqueue(async () => {
    if (prev !== undefined) fs.writeFileSync(path.join(BACKUP_DIR, `${Date.now()}-${name}`), JSON.stringify(prev, null, 2));
    try { fs.unlinkSync(path.join(CONTENT_DIR, name)); } catch {}
  });
}
const backupCount = async () => (q ? Number((await q('select count(*)::int c from content_backups'))[0].c) : fs.readdirSync(BACKUP_DIR).length);
const flush = () => writeChain;

module.exports = { init, getUser, allUsers, saveUser, deleteUser, getEdited, isEdited, saveContent, resetContent, backupCount, flush, get mode() { return mode; } };
