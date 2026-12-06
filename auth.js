// Discord OAuth2 綁定 + 簽名 session + 簡易 JSON 儲存
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1578917087198580798';
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
const GUILD_ID = process.env.DISCORD_GUILD_ID || '1352920289172000808';
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || '';
// 預設管理員:伺服器擁有者。可用逗號分隔加入更多 Discord 使用者 ID
const ADMINS = new Set(
  (process.env.ADMIN_DISCORD_IDS || '1356068158435234022').split(',').map((s) => s.trim()).filter(Boolean)
);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update('dev-' + CLIENT_SECRET).digest('hex');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'storage');
const DB_FILE = path.join(DATA_DIR, 'users.json');
const API = 'https://discord.com/api/v10';

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!CLIENT_SECRET) console.warn('[auth] DISCORD_CLIENT_SECRET 未設定');
if (!process.env.BASE_URL) console.warn('[auth] BASE_URL 未設定,將由請求推測回呼網址');
const readDb = () => { try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { return { users: {} }; } };
const writeDb = (db) => { const t = DB_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db, null, 2)); fs.renameSync(t, DB_FILE); };

const b64 = (b) => Buffer.from(b).toString('base64url');
function sign(payload) {
  const body = b64(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}
function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const good = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(good);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.exp && p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function redirectUri(req) {
  const base = BASE_URL || `${req.protocol}://${req.get('host')}`;
  return `${base}/auth/discord/callback`;
}
const isProd = () => process.env.NODE_ENV === 'production' || !!process.env.RENDER;
const cookieOpts = (maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: isProd(), maxAge, path: '/' });

function currentUser(req) {
  const s = verify(req.cookies && req.cookies.sid);
  if (!s) return null;
  const u = readDb().users[s.id];
  if (!u) return null;
  return { ...u, isAdmin: ADMINS.has(u.id) };
}

function attachUser(req, _res, next) { req.user = currentUser(req); next(); }
function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect('/auth/discord?next=' + encodeURIComponent(req.originalUrl));
  if (!req.user.isAdmin) return res.status(403).send('forbidden');
  next();
}

async function discordJson(url, opts = {}) {
  // Discord 官方要求 API 請求帶 User-Agent,缺少時雲端 IP 較容易被 Cloudflare 擋下
  opts.headers = { 'User-Agent': 'DiscordBot (https://ussr-website.onrender.com, 1.0)', Accept: 'application/json', ...(opts.headers || {}) };
  let r, t;
  for (let attempt = 0; ; attempt++) {
    r = await fetch(url, { ...opts, signal: AbortSignal.timeout(15000) });
    t = await r.text();
    if (r.status !== 429 || attempt >= 2) break;
    let wait = Number(r.headers.get('retry-after'));
    try { const jj = JSON.parse(t); if (jj && jj.retry_after) wait = Number(jj.retry_after); } catch {}
    if (!(wait > 0) || wait > 6) break; // 要等太久就不卡住使用者,直接回報
    await new Promise((res) => setTimeout(res, Math.ceil(wait * 1000) + 200));
  }
  let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) { const e = new Error(`Discord ${r.status}: ${t.slice(0, 200)}`); e.status = r.status; e.code = (j && (j.error || j.code)) || ('http_' + r.status); e.body = t.replace(/\s+/g, ' ').slice(0, 80); throw e; }
  return j;
}

function mount(app) {
  app.get('/auth/discord', (req, res) => {
    if (!CLIENT_SECRET) return res.status(500).send('尚未設定 DISCORD_CLIENT_SECRET');
    const state = crypto.randomBytes(16).toString('hex');
    const next = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//') ? req.query.next : '/account';
    res.cookie('oauth_state', sign({ state, next, exp: Date.now() + 10 * 60 * 1000 }), cookieOpts(10 * 60 * 1000));
    const q = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: redirectUri(req), state, prompt: 'none' });
    res.redirect(`https://discord.com/oauth2/authorize?${q}`);
  });

  app.get('/auth/discord/callback', async (req, res) => {
    let _step = 'init';
    try {
      const saved = verify(req.cookies && req.cookies.oauth_state);
      res.clearCookie('oauth_state', { path: '/' });
      if (req.query.error) return res.redirect('/?login=denied');
      if (!saved || !req.query.state || saved.state !== req.query.state || !req.query.code) return res.status(400).send('登入驗證失敗(state 不符),請重新嘗試。');
      _step = 'token';
      const tok = await discordJson(`${API}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64') },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(req) }),
      });
      _step = 'identify';
      const me = await discordJson(`${API}/users/@me`, { headers: { Authorization: `${tok.token_type} ${tok.access_token}` } });
      // 以 Bot 檢查是否為伺服器成員(Bot 可讀單一成員,不需 Members Intent)
      let member = null;
      if (BOT_TOKEN) {
        try { member = await discordJson(`${API}/guilds/${GUILD_ID}/members/${me.id}`, { headers: { Authorization: `Bot ${BOT_TOKEN}` } }); } catch { member = null; }
      }
      _step = 'save';
      const db = readDb();
      const prev = db.users[me.id] || {};
      db.users[me.id] = {
        id: me.id,
        username: me.username,
        globalName: me.global_name || null,
        avatar: me.avatar || null,
        inGuild: !!member,
        nick: member ? member.nick || null : null,
        roles: member ? member.roles : [],
        boundAt: prev.boundAt || new Date().toISOString(),
        lastLogin: new Date().toISOString(),
      };
      writeDb(db);
      res.cookie('sid', sign({ id: me.id, exp: Date.now() + 7 * 864e5 }), cookieOpts(7 * 864e5));
      res.redirect(saved.next || '/account');
    } catch (e) {
      if (e && typeof e === 'object' && !e.step) e.step = typeof _step === 'string' ? _step : 'unknown';
      console.error('oauth callback error:', e && e.stack || e);
      const step = (e && e.step) || 'unknown';
      const detail = String((e && (e.body ? 'HTTP ' + e.status + ' ' + e.body : (e.cause && e.cause.code || e.cause && e.cause.message || e.message))) || e).replace(/[<>&]/g, '').slice(0, 160);
      const hint = {
        invalid_client: '網站設定的 DISCORD_CLIENT_SECRET 不正確或已被重置,請管理員到 Render 更新。',
        invalid_grant: '授權碼無效或已過期,或 Redirect URI 與 Discord 後台不一致,請重新登入。',
        http_429: 'Discord 暫時限制了本站伺服器的連線(多半是共用主機 IP 被限流),通常幾十分鐘到數小時內會自動解除。請稍後再按一次「Discord 登入」。若長期出現,請管理員改用付費主機方案或固定出口 IP。',
        invalid_request: '請求格式錯誤,請檢查 BASE_URL 與 Discord 後台 Redirects 是否一致。',
      }[e.code] || '請稍後再試。';
      res.status(500).send(`<meta charset="utf-8"><body style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 16px"><h2>Discord 登入失敗</h2><p>${hint}</p><p style="color:#888">錯誤代碼:${String(e.code).replace(/[<>&]/g,'')}</p><p style="color:#888">步驟:${step}<br>細節:${detail}</p><p><a href="/">返回首頁</a></p></body>`);
    }
  });

  app.post('/auth/logout', (req, res) => { res.clearCookie('sid', { path: '/' }); res.redirect('/'); });

  app.post('/auth/unbind', (req, res) => {
    if (!req.user) return res.redirect('/');
    const db = readDb(); delete db.users[req.user.id]; writeDb(db);
    res.clearCookie('sid', { path: '/' }); res.redirect('/?unbound=1');
  });
}

const avatarUrl = (u) => u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;

module.exports = { mount, attachUser, requireAdmin, readDb, avatarUrl, ADMINS, GUILD_ID };
