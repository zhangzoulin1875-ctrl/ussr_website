// 自動身分組:新成員加入就給「未登記」;入境確認授予「人民群眾」時移除「未登記」;並可批次修正既有成員。
// 設定存 autorole_config.json:{ enabled, roleId(未登記), doneRoleId(人民群眾,有它就代表已登記), job }
const db = require('./db');

const KEY = 'autorole_config.json';
const cur = () => { let c = db.getEdited(KEY); if (!c) { c = { enabled: false, roleId: null, doneRoleId: null, job: null }; db.saveContent(KEY, c); } return c; };
const save = () => db.saveContent(KEY, cur());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 套用前的安全驗證:與入境、政審共用同一份(含管理類權限會被拒絕,且 Bot 必須能授予)
const grantProblem = (guild, role) => require('./entry').grantProblem(guild, role, '加入伺服器');

// 判斷一個成員該怎麼處理。純函式,方便測試:
//   add    → 完全沒有任何身分組 → 給「未登記」
//   remove → 同時有「未登記」與「已登記」→ 移除「未登記」
//   none   → 其他(有別的身分組的人是有身分的人,不動)
function plan(member, c) {
  if (!member || member.user.bot) return 'none';
  const has = (id) => !!id && member.roles.cache.has(id);
  if (has(c.roleId) && has(c.doneRoleId)) return 'remove';
  if (member.roles.cache.size <= 1 && c.roleId) return 'add';       // 只有 @everyone
  return 'none';
}

// 新成員加入
async function onJoin(member) {
  const c = cur(); if (!c.enabled || !c.roleId || member.user.bot) return { ok: false, skip: true };
  const role = member.guild.roles.cache.get(c.roleId) || (await member.guild.roles.fetch(c.roleId).catch(() => null));
  if (!role) return { ok: false, why: '身分組已不存在' };
  const why = grantProblem(member.guild, role); if (why) { console.error('[AutoRole] 拒絕授予:', why); return { ok: false, why }; }
  if (member.roles.cache.has(role.id)) return { ok: true, had: true };
  try { await member.roles.add(role, '自動身分組:新成員加入'); return { ok: true }; }
  catch (e) { console.error('[AutoRole] 授予失敗:', e.message); return { ok: false, why: e.message }; }
}

// 入境確認後(人民群眾已授予):把「未登記」拿掉,避免同時擁有兩個
async function afterRegistered(member) {
  const c = cur(); if (!c.enabled || !c.roleId || !member) return false;
  if (!member.roles.cache.has(c.roleId)) return false;
  try { await member.roles.remove(c.roleId, '自動身分組:已完成入境登記'); return true; }
  catch (e) { console.error('[AutoRole] 移除未登記失敗:', e.message); return false; }
}

// 預覽:數出會被處理的人,不動手
async function scan(guild) {
  const c = cur(); const ms = await guild.members.fetch();
  const add = [], remove = [], other = [];
  for (const m of ms.values()) {
    if (m.user.bot) continue;
    const p = plan(m, c);
    if (p === 'add') add.push(m); else if (p === 'remove') remove.push(m);
    else if (c.doneRoleId && !m.roles.cache.has(c.doneRoleId) && !m.roles.cache.has(c.roleId)) other.push(m);   // 有別的身分,沒有人民群眾也沒有未登記:只列出,不動
  }
  return { total: ms.size, add, remove, other };
}

// 批次修正(背景慢跑):每次呼叫之間間隔,避免撞 Discord 限流;可被 stop() 中止;一次只跑一個
let running = false, stopFlag = false;
const isRunning = () => running;
const stop = () => { if (running) stopFlag = true; return running; };
async function runFix(guild, { onProgress } = {}) {
  if (running) return { ok: false, why: '已有一個批次在執行' };
  const c = cur(); if (!c.roleId) return { ok: false, why: '尚未設定「未登記」身分組' };
  const role = guild.roles.cache.get(c.roleId) || (await guild.roles.fetch(c.roleId).catch(() => null));
  if (!role) return { ok: false, why: '「未登記」身分組已不存在' };
  const why = grantProblem(guild, role); if (why) return { ok: false, why };
  running = true; stopFlag = false;
  const r = { added: 0, removed: 0, failed: 0, stopped: false, startedAt: Date.now() };
  c.job = { running: true, startedAt: r.startedAt }; await save();
  try {
    const s = await scan(guild); const todo = [...s.remove.map((m) => ['remove', m]), ...s.add.map((m) => ['add', m])];
    r.todo = todo.length;
    for (let i = 0; i < todo.length; i++) {
      if (stopFlag) { r.stopped = true; break; }
      const [kind, m] = todo[i];
      try {
        // 動手前重新確認(中間可能已被別人改過;也避免用過期快取)
        const fresh = await guild.members.fetch({ user: m.id, force: true }).catch(() => null);
        if (!fresh || plan(fresh, c) !== kind) continue;
        if (kind === 'add') { await fresh.roles.add(role, '自動身分組:批次修正(沒有任何身分組)'); r.added++; }
        else { await fresh.roles.remove(role, '自動身分組:批次修正(已是人民群眾,移除未登記)'); r.removed++; }
      } catch (e) { r.failed++; if (r.failed <= 3) console.error('[AutoRole] 批次單筆失敗:', e.message); }
      if (onProgress && (i + 1) % 100 === 0) onProgress(i + 1, todo.length, r);
      await sleep(350);
    }
  } finally {
    running = false; stopFlag = false; r.finishedAt = Date.now();
    c.job = { running: false, startedAt: r.startedAt, finishedAt: r.finishedAt, added: r.added, removed: r.removed, failed: r.failed, stopped: r.stopped, todo: r.todo || 0 }; await save();
  }
  return { ok: true, ...r };
}

module.exports = { cur, save, plan, onJoin, afterRegistered, scan, runFix, stop, isRunning, grantProblem };
