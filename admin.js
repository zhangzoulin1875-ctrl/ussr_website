// 管理後台:Discord 登入 + 伺服器管理員權限(即時向 Discord 確認);可編輯 data/*.json 全部內容
// 備援:設環境變數 ADMIN_PASSWORD_LOGIN=1 才啟用 SESSION_SECRET 密碼登入(Discord 無法使用時救急)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const PASSWORD_LOGIN = process.env.ADMIN_PASSWORD_LOGIN === '1';

const SESSION_SECRET = process.env.SESSION_SECRET || '';
const DEFAULT_DIR = path.join(__dirname, 'data');

// cookie 簽章金鑰由 SESSION_SECRET 衍生,cookie 內不含密碼
const COOKIE_KEY = crypto.createHmac('sha256', SESSION_SECRET || 'unset').update('admin-cookie-v1').digest();
const FILES = {
  'site.json': '國家基本資料、簡介、立國三柱',
  'government.json': '政府架構、職位、部門、加盟共和國',
  'constitution.json': '憲法條文與現行法令',
  'news.json': '新聞公告',
  'history.json': '歷史大事記與地圖說明',
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 供前台讀取:優先用後台編輯過的版本
function loadContent(name) {
  const edited = db.getEdited(name);
  if (edited !== undefined) return edited;
  return JSON.parse(fs.readFileSync(path.join(DEFAULT_DIR, name), 'utf8'));
}

const sign = (obj) => { const b = Buffer.from(JSON.stringify(obj)).toString('base64url'); return b + '.' + crypto.createHmac('sha256', COOKIE_KEY).update(b).digest('base64url'); };
function verify(tok) {
  if (!tok || !tok.includes('.')) return null;
  const [b, m] = tok.split('.');
  const good = crypto.createHmac('sha256', COOKIE_KEY).update(b).digest('base64url');
  const x = Buffer.from(m), y = Buffer.from(good);
  if (x.length !== y.length || !crypto.timingSafeEqual(x, y)) return null;
  try { const p = JSON.parse(Buffer.from(b, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}
function passwordOk(input) {
  if (!SESSION_SECRET) return false;
  const a = crypto.createHash('sha256').update(String(input)).digest();
  const b = crypto.createHash('sha256').update(SESSION_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}

// 登入失敗限速:每 IP 15 分鐘內最多 8 次
const fails = new Map();
function limited(ip) {
  const now = Date.now(); const f = (fails.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  fails.set(ip, f); return f.length >= 8;
}
const noteFail = (ip) => { const f = fails.get(ip) || []; f.push(Date.now()); fails.set(ip, f); };

const isProd = () => process.env.NODE_ENV === 'production' || !!process.env.RENDER;
const cookieOpts = (maxAge) => ({ httpOnly: true, sameSite: 'strict', secure: isProd(), maxAge, path: '/admin' });

const page = (title, body) => `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | 管理後台</title>
<link rel="stylesheet" href="/css/style.css"><style>
.adm{max-width:960px;margin:0 auto;padding:30px 18px 60px}.adm h1{color:var(--dark-red)}
.adm textarea{width:100%;min-height:62vh;font:14px/1.5 ui-monospace,Menlo,Consolas,monospace;padding:12px;border:2px solid var(--gold2);border-radius:4px;background:#fff;tab-size:2}
.adm input[type=password]{padding:10px;font-size:1rem;border:2px solid var(--gold2);border-radius:4px;width:100%;max-width:320px}
.adm .list{display:grid;gap:12px;margin:20px 0}.adm .item{background:#fff;border-left:8px solid var(--red);padding:14px 18px;display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap}
.adm .msg{padding:10px 14px;border-radius:4px;margin:12px 0}.ok{background:#e3f4e6;border:1px solid #1b6b2f}.err{background:#fde4e4;border:1px solid #b30000}
.adm .bar{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}.adm button{font-family:inherit;cursor:pointer}
</style></head><body><header class="topbar"><a class="brand" href="/"><span class="star">☭</span><span><strong>USSR</strong><small>管理後台</small></span></a><nav><a href="/">返回網站</a><a href="/admin">內容管理</a></nav></header><main class="adm">${body}</main></body></html>`;

function mount(app) {
  const r = express.Router();
  r.use(express.urlencoded({ extended: false, limit: '2mb' }));
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  const session = (req) => verify(req.cookies && req.cookies.adm);
  // Discord 路線:每個請求即時確認伺服器管理員權限;並以簽名 cookie 內的 csrf 防護表單
  const csrfFor = (req) => crypto.createHmac('sha256', COOKIE_KEY).update('csrf:' + req.user.id + ':' + String(req.cookies.sid || '').slice(-16)).digest('base64url');
  const guard = async (req, res, next) => {
    if (PASSWORD_LOGIN && session(req)) { req.csrf = session(req).csrf; return next(); }
    return auth.requireAdmin(req, res, () => { req.csrf = csrfFor(req); next(); });
  };
  const csrfOk = (req) => typeof req.body?.csrf === 'string' && req.body.csrf === req.csrf;

  r.get('/login', (req, res) => {
    if (!PASSWORD_LOGIN) return res.redirect('/auth/discord?next=/admin');
    if (session(req)) return res.redirect('/admin');
    const warn = !SESSION_SECRET ? '<div class="msg err">伺服器尚未設定 SESSION_SECRET,密碼備援無法登入。</div>' : '';
    res.send(page('登入', `<h1>管理後台登入</h1><p><a class="btn btn-red" href="/auth/discord?next=/admin">用 Discord 登入(伺服器管理員)</a></p><hr>${warn}${req.query.e ? '<div class="msg err">密碼錯誤或嘗試次數過多。</div>' : ''}<form method="post" action="/admin/login"><p>備援:密碼(Render 環境變數 SESSION_SECRET)</p><p><input type="password" name="password" autocomplete="current-password"></p><p><button class="btn btn-outline-dark">密碼登入</button></p></form>`));
  });
  r.post('/login', (req, res) => {
    if (!PASSWORD_LOGIN) return res.status(404).send('not found');
    const ip = req.ip;
    if (limited(ip) || !passwordOk(req.body.password)) { noteFail(ip); return res.redirect('/admin/login?e=1'); }
    res.cookie('adm', sign({ csrf: crypto.randomBytes(16).toString('hex'), exp: Date.now() + 8 * 3600 * 1000 }), cookieOpts(8 * 3600 * 1000));
    res.redirect('/admin');
  });
  r.post('/logout', (req, res) => { res.clearCookie('adm', { path: '/admin' }); res.clearCookie('sid', { path: '/' }); res.redirect('/'); });

  r.get('/', guard, (req, res) => {
    const items = Object.entries(FILES).map(([f, d]) => {
      const edited = db.isEdited(f);
      return `<div class="item"><div><b>${esc(f)}</b>${edited ? ' <span class="tag ok">已編輯</span>' : ''}<br><small>${esc(d)}</small></div><a class="btn btn-red" href="/admin/edit/${encodeURIComponent(f)}">編輯</a></div>`;
    }).join('');
    const persist = db.mode === 'file' ? '<div class="msg err">未連接資料庫(DATABASE_URL 未設定):後台的修改在伺服器重啟或重新部署後會消失。</div>' : `<div class="msg ok">資料庫已連線(${esc(db.mode)}),修改會永久保存。</div>`;
    res.send(page('內容管理', `<h1>內容管理</h1>${persist}${req.query.saved ? '<div class="msg ok">已儲存,前台立即生效。</div>' : ''}<div class="list">${items}</div>
      <p>地圖圖片:將 <code>map.png</code> 放進倉庫的 <code>public/img/</code>。</p>
      <form method="post" action="/admin/logout"><input type="hidden" name="csrf" value="${esc(req.csrf)}"><button class="btn btn-outline-dark">登出</button></form>`));
  });

  r.get('/edit/:file', guard, (req, res) => {
    const f = req.params.file; if (!FILES[f]) return res.status(404).send('not found');
    const text = JSON.stringify(loadContent(f), null, 2);
    const msg = req.query.e ? `<div class="msg err">儲存失敗:${esc(req.query.e)}</div>` : '';
    res.send(page('編輯 ' + f, `<h1>編輯 ${esc(f)}</h1><p>${esc(FILES[f])}。內容須為合法 JSON,儲存前會自動檢查並備份舊版。</p>${msg}
      <form method="post" action="/admin/edit/${encodeURIComponent(f)}"><input type="hidden" name="csrf" value="${esc(req.csrf)}"><textarea name="content" spellcheck="false">${esc(text)}</textarea>
      <div class="bar"><button class="btn btn-red">儲存</button><a class="btn btn-outline-dark" href="/admin">取消</a></div></form>
      <form method="post" action="/admin/reset/${encodeURIComponent(f)}" onsubmit="return confirm('還原成倉庫預設內容?目前編輯會被覆蓋(會先備份)。')"><input type="hidden" name="csrf" value="${esc(req.csrf)}"><div class="bar"><button class="btn btn-outline-dark">還原為預設</button></div></form>`));
  });

  r.post('/edit/:file', guard, async (req, res) => {
    const f = req.params.file; if (!FILES[f]) return res.status(404).send('not found');
    if (!csrfOk(req)) return res.status(403).send('csrf');
    let parsed;
    try { parsed = JSON.parse(String(req.body.content || '')); } catch (e) { return res.redirect(`/admin/edit/${encodeURIComponent(f)}?e=${encodeURIComponent('JSON 格式錯誤:' + e.message)}`); }
    const expectArray = Array.isArray(loadContent(f));
    if (expectArray !== Array.isArray(parsed) || typeof parsed !== 'object' || parsed === null) return res.redirect(`/admin/edit/${encodeURIComponent(f)}?e=${encodeURIComponent('頂層結構與原檔不符(陣列/物件)')}`);
    await db.saveContent(f, parsed);
    res.redirect('/admin?saved=1');
  });
  r.post('/reset/:file', guard, async (req, res) => {
    const f = req.params.file; if (!FILES[f]) return res.status(404).send('not found');
    if (!csrfOk(req)) return res.status(403).send('csrf');
    await db.resetContent(f);
    res.redirect('/admin?saved=1');
  });

  r.use((req, res, next) => (req.path.startsWith('/discord') ? next('router') : next()));
  app.use('/admin', r);
}
module.exports = { mount, loadContent };
