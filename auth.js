// Discord OAuth2 綁定 + 簽名 session + 簡易 JSON 儲存
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');

const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1578917087198580798';
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
const GUILD_ID = process.env.DISCORD_GUILD_ID || '1352920289172000808';
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update('dev-' + CLIENT_SECRET).digest('hex');
const API = 'https://discord.com/api/v10';
// 登入橋接:Render 的出口 IP 被 Discord 擋(429)時,改由 HuggingFace 用 code 換 token 並查身分,簽章後導回本站。
// 兩個都設才啟用;沒設就是原本的流程(Render 自己呼叫 Discord)。
const BRIDGE_URL = (process.env.AUTH_BRIDGE_URL || '').replace(/\/+$/, '');          // 例:https://zhangzoulin-cccp-bot.hf.space
const BRIDGE_SECRET = process.env.AUTH_BRIDGE_SECRET || '';
const bridgeOn = () => !!(BRIDGE_URL && BRIDGE_SECRET);
const bsign = (payload) => { const body = Buffer.from(JSON.stringify(payload)).toString('base64url'); return `${body}.${crypto.createHmac('sha256', BRIDGE_SECRET).update(body).digest('base64url')}`; };
function bverify(token) {
  try {
    const [body, mac] = String(token).split('.'); if (!body || !mac) return null;
    const good = crypto.createHmac('sha256', BRIDGE_SECRET).update(body).digest('base64url'); const a = Buffer.from(mac), b = Buffer.from(good);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()); if (!p || typeof p !== 'object') return null;
    if (p.exp !== undefined && Number(p.exp) < Date.now() / 1000) return null;      // HF 簽的 exp 是秒;Render 簽的 state 也用秒
    return p;
  } catch { return null; }
}
const usedNonce = new Map();      // nonce → 到期時間;橋接結果只能用一次(防重放)
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') && !/[\r\n]/.test(n) ? n.slice(0, 300) : '/account');

if (!CLIENT_SECRET) console.warn('[auth] DISCORD_CLIENT_SECRET 未設定');
if (!process.env.BASE_URL) console.warn('[auth] BASE_URL 未設定,將由請求推測回呼網址');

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
  const u = db.getUser(s.id);
  if (!u) return null;
  return u;
}

// ── 伺服器管理者權限:向 Discord 即時計算(擁有者,或身分組權限聯集含 ADMINISTRATOR)──
const ADMINISTRATOR = 8n;
const permCache = new Map(); // userId -> { at, ok, why }
const PERM_TTL = 60 * 1000;
let guildCache = null;
async function getGuild() {
  if (guildCache && Date.now() - guildCache.at < PERM_TTL) return guildCache.g;
  const g = await discordJson(`${API}/guilds/${GUILD_ID}`, { headers: { Authorization: `Bot ${BOT_TOKEN}` } });
  guildCache = { at: Date.now(), g }; return g;
}
// 回傳 { ok, why }:why = owner | admin-role | not-admin | not-member | error
async function checkGuildAdmin(userId, { fresh = false } = {}) {
  if (!BOT_TOKEN) return { ok: false, why: 'error', detail: '伺服器未設定 DISCORD_BOT_TOKEN' };
  const c = permCache.get(userId);
  if (!fresh && c && Date.now() - c.at < PERM_TTL) return c;
  let res;
  try {
    const g = await getGuild();
    let member;
    try { member = await discordJson(`${API}/guilds/${GUILD_ID}/members/${userId}`, { headers: { Authorization: `Bot ${BOT_TOKEN}` } }); }
    catch (e) { if (e.status === 404) { res = { ok: false, why: 'not-member' }; } else throw e; }
    if (!res) {
      if (String(g.owner_id) === String(userId)) res = { ok: true, why: 'owner' };
      else {
        const byId = new Map(g.roles.map((r) => [r.id, r]));
        let p = BigInt((byId.get(g.id) || { permissions: '0' }).permissions); // @everyone
        for (const rid of member.roles || []) { const r = byId.get(rid); if (r) p |= BigInt(r.permissions); }
        res = (p & ADMINISTRATOR) ? { ok: true, why: 'admin-role' } : { ok: false, why: 'not-admin' };
      }
    }
  } catch (e) {
    // 查詢失敗時一律拒絕(寧可進不去,不可誤放行);不快取錯誤
    return { ok: false, why: 'error', detail: String(e.body || e.message || e).slice(0, 100) };
  }
  res.at = Date.now(); permCache.set(userId, res); return res;
}

function attachUser(req, _res, next) { req.user = currentUser(req); next(); }
function denyPage(res, status, title, msg, extra = '') {
  res.status(status).send(`<meta charset="utf-8"><meta name="robots" content="noindex"><body style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 16px"><h2>${title}</h2><p>${msg}</p>${extra}<p><a href="/">返回首頁</a></p></body>`);
}
const DENY = {
  'not-admin': ['沒有進入權限', '後台只開放給「在聯盟伺服器擁有管理員權限」的成員。你的帳號在伺服器內沒有管理員權限。'],
  'not-member': ['沒有進入權限', '你的 Discord 帳號不在聯盟伺服器內,無法進入後台。'],
  'error': ['暫時無法確認權限', '無法向 Discord 確認你的管理員權限,為安全起見先拒絕。請稍後再試。'],
};
// 後台守門:需 Discord 登入,且每次(60 秒內快取)向 Discord 重新確認伺服器管理員權限
async function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect('/auth/discord?next=' + encodeURIComponent(req.originalUrl));
  const r = await checkGuildAdmin(req.user.id);
  if (r.ok) { req.adminWhy = r.why; return next(); }
  const [t, m] = DENY[r.why] || DENY.error;
  denyPage(res, r.why === 'error' ? 503 : 403, t, m, r.detail ? `<p style="color:#888">細節:${String(r.detail).replace(/[<>&]/g, '')}</p>` : '');
}

async function discordJson(url, opts = {}) {
  // Discord 官方要求 API 請求帶 User-Agent,缺少時雲端 IP 較容易被 Cloudflare 擋下
  opts.headers = { 'User-Agent': 'DiscordBot (https://cccp-website.onrender.com, 1.0)', Accept: 'application/json', ...(opts.headers || {}) };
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
    if (bridgeOn()) {
      // 橋接模式:state = Render 簽章(HF 會驗);n 同時存在 oauth_state cookie,HF 回傳結果必須帶回同一個 n(綁定發起登入的瀏覽器,防登入固定攻擊)
      const bstate = bsign({ n: state, next, exp: Math.floor(Date.now() / 1000) + 600 });
      const q = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: `${BRIDGE_URL}/auth/callback`, state: bstate, prompt: 'none' });
      return res.redirect(`https://discord.com/oauth2/authorize?${q}`);
    }
    const q = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: redirectUri(req), state, prompt: 'none' });
    res.redirect(`https://discord.com/oauth2/authorize?${q}`);
  });

  // 接收 HuggingFace 導回的登入結果(橋接模式)
  app.get('/auth/bridge', async (req, res) => {
    const fail = (msg, code = 400) => res.status(code).send(`<meta charset="utf-8"><body style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 16px"><h2>Discord 登入失敗</h2><p>${msg}</p><p><a href="/auth/discord">重新登入</a>|<a href="/">返回首頁</a></p></body>`);
    try {
      if (!bridgeOn()) return fail('登入橋接未啟用。', 404);
      const saved = verify(req.cookies && req.cookies.oauth_state); res.clearCookie('oauth_state', { path: '/' });
      if (req.query.err) {
        const step = String(req.query.err).replace(/[^a-z_]/gi, '').slice(0, 20), st = String(req.query.st || '').replace(/[^\w]/g, '').slice(0, 10);
        const hint = st === '429' ? 'Discord 暫時限制了登入服務的連線,請稍後(幾分鐘到數小時)再試。' : step === 'config' ? '登入橋接尚未設定完成,請管理員檢查 HuggingFace 的密鑰。' : step === 'state' ? '登入已過期或重複使用,請重新登入。' : '請稍後再試。';
        return fail(`${hint}<br><small style="color:#888">步驟:${step}|狀態:${st}</small>`, 502);
      }
      const r = bverify(req.query.r);
      if (!r || !r.id || !r.nonce || !saved) return fail('登入驗證失敗(簽章無效或已過期),請重新嘗試。');
      // 簽章結果必須屬於「這個瀏覽器發起的這次登入」:HF 簽出的 st 必須等於 cookie 裡的 state
      if (!r.st || r.st !== saved.state) return fail('登入驗證失敗(與發起登入的瀏覽器不符),請重新嘗試。');
      const now = Date.now(); for (const [k, v] of usedNonce) if (v < now) usedNonce.delete(k);
      if (usedNonce.has(r.nonce)) return fail('這個登入結果已經被使用過,請重新登入。');
      usedNonce.set(r.nonce, now + 5 * 60 * 1000);
      const prev = db.getUser(r.id) || {};
      await db.saveUser({
        id: String(r.id), username: String(r.username || '').slice(0, 64), globalName: r.globalName ? String(r.globalName).slice(0, 64) : null, avatar: r.avatar ? String(r.avatar).slice(0, 64) : null,
        inGuild: !!r.inGuild, nick: r.nick ? String(r.nick).slice(0, 64) : null, roles: Array.isArray(r.roles) ? r.roles.map(String).slice(0, 250) : [],
        boundAt: prev.boundAt || new Date().toISOString(), lastLogin: new Date().toISOString(),
      });
      res.cookie('sid', sign({ id: String(r.id), exp: Date.now() + 7 * 864e5 }), cookieOpts(7 * 864e5));
      res.redirect(safeNext(saved.next));
    } catch (e) { console.error('bridge error:', e && e.stack || e); return fail('請稍後再試。', 500); }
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
      const prev = db.getUser(me.id) || {};
      await db.saveUser({
        id: me.id,
        username: me.username,
        globalName: me.global_name || null,
        avatar: me.avatar || null,
        inGuild: !!member,
        nick: member ? member.nick || null : null,
        roles: member ? member.roles : [],
        boundAt: prev.boundAt || new Date().toISOString(),
        lastLogin: new Date().toISOString(),
      });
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

  app.post('/auth/unbind', async (req, res) => {
    if (!req.user) return res.redirect('/');
    db.deleteUser(req.user.id);
    res.clearCookie('sid', { path: '/' }); res.redirect('/?unbound=1');
  });
}

const avatarUrl = (u) => u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;

module.exports = { mount, attachUser, requireAdmin, checkGuildAdmin, avatarUrl, GUILD_ID };
