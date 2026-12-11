const express = require('express');
const fs = require('fs');
const path = require('path');
const cookieParser = require('cookie-parser');
const auth = require('./auth');
const db = require('./db');
const admin = require('./admin');

const app = express();
const PORT = process.env.PORT || 3000;
const DISCORD_INVITE = process.env.DISCORD_INVITE || 'https://discord.gg/your-invite-code';

const load = (f) => admin.loadContent(f);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NAV = [
  ['/', '首頁'],
  ['/government', '政府架構'],
  ['/constitution', '憲法法律'],
  ['/news', '新聞公告'],
  ['/history', '歷史地圖'],
  ['/join', '加入我們'],
];

let CUR = null;
function layout(site, active, title, body) {
  const u = CUR;
  const userBox = u
    ? `<div class="userbox"><img src="${esc(auth.avatarUrl(u))}" alt=""><a href="/account">${esc(u.globalName || u.username)}</a></div>`
    : `<a class="login-btn" href="/auth/discord">Discord 登入</a>`;
  const nav = NAV.map(([href, label]) =>
    `<a href="${href}" class="${href === active ? 'active' : ''}"${href === active ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | ${esc(site.name)}</title>
<meta name="description" content="${esc(site.name)}官方網站:Discord 模擬國家,政治模擬與角色扮演社群。">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' fill='%23b30000'/><text x='50' y='72' font-size='64' text-anchor='middle' fill='%23ffd700'>☭</text></svg>">
<link rel="stylesheet" href="/css/style.css">
<script>document.documentElement.classList.add('js')</script>
</head>
<body>
<header class="topbar">
  <a class="brand" href="/"><span class="star">☭</span><span><strong>${esc(site.abbr)}</strong><small>${esc(site.name)}</small></span></a>
  <button class="menu-btn" aria-label="選單" aria-expanded="false" aria-controls="site-nav" onclick="const o=document.body.classList.toggle('nav-open');this.setAttribute('aria-expanded',o)">☰</button>
  <nav id="site-nav">${nav}${userBox}</nav>
</header>
<main>${body}</main>
<footer>
  <img class="footer-flag" src="/img/flag.svg" alt="" width="120" height="64" loading="lazy">
  <div class="footer-star">☭</div>
  <p class="motto">${esc(site.motto)}</p>
  <p class="small">本站為 Discord 模擬國家的虛構設定,不代表任何現實政治立場。</p>
  <p class="small">© ${new Date().getFullYear()} ${esc(site.name)} · <a href="/admin" rel="nofollow">管理</a></p>
</footer>
<button class="to-top" aria-label="回到頂端" title="回到頂端">▲</button>
<script src="/js/main.js"></script>
<script src="/js/scene.js" defer></script>
</body>
</html>`;
}

const pageHead = (t, sub, banner) => `<section class="page-head"${banner ? ` style="--banner:url('/img/${banner}.svg')"` : ''}><div class="ph-deco" aria-hidden="true"><span>★</span><span>☭</span><span>★</span></div><h1>${esc(t)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</section>`;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(cookieParser());
app.use(auth.attachUser);
app.use((req, _res, next) => { CUR = req.user; next(); });
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

auth.mount(app);
admin.mount(app);





app.get('/healthz', (_req, res) => res.send('ok'));   // 輕量:不查資料庫,保活與外部監控都打這個
// 保活狀態(公開,只回最少資訊:不含網址與錯誤內容)
app.get('/healthz/keepalive', (_req, res) => {
  const k = require('./keepalive').state; const ago = (t) => (t ? Math.round((Date.now() - t) / 60000) : null);
  res.json({ enabled: k.enabled, ok: k.ok, fail: k.fail, last_ok_minutes_ago: ago(k.lastOk), uptime_minutes: Math.round(process.uptime() / 60), bot: require('./bot').botHealth() });
});

app.get('/', (_req, res) => {
  const site = load('site.json');
  const news = load('news.json').slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  const body = `
<section class="hero has-scene">
  <div class="scene" aria-hidden="true">
    <div class="layer l-sky" data-depth="0.02" data-scroll="0.05"><img src="/img/scene-sky.svg" alt="" width="1600" height="700" fetchpriority="high"></div>
    <div class="layer l-far" data-depth="0.05" data-scroll="0.10"><img src="/img/scene-far.svg" alt="" width="1600" height="700"></div>
    <div class="glow"></div>
    <div class="layer l-mid" data-depth="0.10" data-scroll="0.17"><img src="/img/scene-mid.svg" alt="" width="1600" height="700"></div>
    <div class="layer l-near" data-depth="0.18" data-scroll="0.26"><img src="/img/scene-near.svg" alt="" width="1600" height="700"></div>
    <div class="layer l-fore" data-depth="0.30" data-scroll="0.36"><img src="/img/scene-fore.svg" alt="" width="1600" height="700"></div>
    <div class="vignette"></div>
  </div>
  <div class="hero-rays" aria-hidden="true"></div>
  <div class="hero-sparks" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>
  <div class="hero-content">
    <div class="hero-star">☭</div>
    <h1>${esc(site.name)}</h1>
    <p class="hero-motto">${esc(site.motto)}</p>
    <div class="hero-actions">
      <a class="btn btn-gold" href="${esc(DISCORD_INVITE)}" target="_blank" rel="noopener">加入 Discord</a>
      <a class="btn btn-outline" href="/constitution">閱讀憲法</a>
    </div>
  </div>
  <div class="scroll-hint" aria-hidden="true">SCROLL</div>
</section>
<section class="container">
  <h2 class="section-title">國家簡介</h2>
  <div class="about">${site.about.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
  <div class="facts reveal-group">
    <div><span>首都</span><b>${esc(site.capital)}</b></div>
    <div><span>建國</span><b>${esc(site.founded)}</b></div>
    <div><span>政體</span><b>${esc(site.government)}</b></div>
    <div><span>語言</span><b>${esc(site.language)}</b></div>
    <div><span>貨幣</span><b>${esc(site.currency)}</b></div>
    <div><span>國歌</span><b>${esc(site.anthem)}</b></div>
  </div>
  <img class="divider" src="/img/divider.svg" alt="" width="520" height="44" loading="lazy">
  <h2 class="section-title">立國三柱</h2>
  <div class="cards pillars reveal-group tilt-wrap">${site.pillars.map((p) => `<article class="card tilt" data-tilt="8"><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></article>`).join('')}</div>
  <h2 class="section-title">國家建設</h2>
  <div class="poster reveal-group tilt-wrap">
    <figure class="tilt" data-tilt="6"><img src="/img/poster-industry.svg" alt="工業建設海報:齒輪、工廠與五角星" width="800" height="600" loading="lazy"><figcaption>工業 · 鋼鐵與齒輪</figcaption></figure>
    <figure class="tilt" data-tilt="6"><img src="/img/poster-agri.svg" alt="農業豐收海報:麥田、拖拉機與落日" width="800" height="600" loading="lazy"><figcaption>農業 · 豐收與土地</figcaption></figure>
    <figure class="tilt" data-tilt="6"><img src="/img/poster-science.svg" alt="科學航天海報:原子軌道與火箭" width="800" height="600" loading="lazy"><figcaption>科學 · 原子與星辰</figcaption></figure>
  </div>
  <h2 class="section-title">最新公告</h2>
  <div class="news-list">${news.map(newsItem).join('')}</div>
  <p class="center"><a class="btn btn-red" href="/news">查看全部公告</a></p>
</section>`;
  res.send(layout(site, '/', '首頁', body));
});

function newsItem(n) {
  const m = String(n.date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dateBlock = m
    ? `<div class="news-date" aria-hidden="true"><b>${m[3]}</b><span>${m[1]}.${m[2]}</span></div>`
    : `<div class="news-date" aria-hidden="true"><b>★</b><span>${esc(n.date)}</span></div>`;
  return `<article class="news">${dateBlock}<div class="news-main"><div class="news-meta"><span class="tag">${esc(n.category)}</span><time datetime="${esc(n.date)}">${esc(n.date)}</time></div><h3>${esc(n.title)}</h3><p>${esc(n.body)}</p></div></article>`;
}

app.get('/government', (_req, res) => {
  const site = load('site.json');
  const g = load('government.json');
  const body = `${pageHead('政府與政體架構', g.intro, 'poster-industry')}
<section class="container">
  <h2 class="section-title">權力機關</h2>
  <div class="org-chart">${g.organs.map((o) => `<div class="org-node"><small>${esc(o.role)}</small><h3>${esc(o.name)}</h3><p>${esc(o.desc)}</p></div>`).join('<div class="org-arrow">▼</div>')}</div>
  <h2 class="section-title">主要職位</h2>
  <div class="cards reveal-group">${g.positions.map((p) => `<article class="card"><h3>${esc(p.title)}</h3><p class="holder">現任:${esc(p.holder)}</p><p>${esc(p.desc)}</p></article>`).join('')}</div>
  <h2 class="section-title">人民委員部</h2>
  <ol class="commissariats reveal-group">${g.commissariats.map((c) => `<li><div><h3>${esc(c.name)}</h3><p>${esc(c.desc)}</p></div></li>`).join('')}</ol>
  <h2 class="section-title">加盟共和國</h2>
  <ul class="republics">${g.republics.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
</section>`;
  res.send(layout(site, '/government', '政府與政體架構', body));
});

app.get('/constitution', (_req, res) => {
  const site = load('site.json');
  const c = load('constitution.json');
  const body = `${pageHead(c.title)}
<section class="container narrow constitution-page">
  <blockquote class="preamble">${esc(c.preamble)}</blockquote>
  ${c.chapters.map((ch) => `<h2 class="section-title">${esc(ch.name)}</h2><ol class="articles">${ch.articles.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>`).join('')}
  <h2 class="section-title">現行法令</h2>
  <div class="table-wrap" tabindex="0" aria-label="現行法令表，可橫向捲動"><table class="laws"><thead><tr><th>編號</th><th>名稱</th><th>日期</th><th>摘要</th></tr></thead>
  <tbody>${c.laws.map((l) => `<tr><td>${esc(l.id)}</td><td>${esc(l.title)}</td><td>${esc(l.date)}</td><td>${esc(l.summary)}</td></tr>`).join('')}</tbody></table></div>
</section>`;
  res.send(layout(site, '/constitution', '憲法與法律', body));
});

app.get('/news', (_req, res) => {
  const site = load('site.json');
  const news = load('news.json').slice().sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const body = `${pageHead('新聞公告', '聯盟最新消息與官方公告', 'poster-science')}
<section class="container narrow"><div class="news-list reveal-group">${news.map(newsItem).join('')}</div></section>`;
  res.send(layout(site, '/news', '新聞公告', body));
});

app.get('/history', (_req, res) => {
  const site = load('site.json');
  const h = load('history.json');
  const hasMap = fs.existsSync(path.join(__dirname, 'public', 'img', 'map.png'));
  const body = `${pageHead('歷史與地圖', h.intro, 'poster-agri')}
<section class="container narrow">
  <h2 class="section-title">大事記</h2>
  <div class="timeline reveal-group">${h.timeline.map((t) => `<div class="tl-item"><div class="tl-date">${esc(t.date)}</div><div class="tl-body"><h3>${esc(t.title)}</h3><p>${esc(t.text)}</p></div></div>`).join('')}</div>
  <h2 class="section-title">疆域地圖</h2>
  ${hasMap ? '<img class="map" src="/img/map.png" alt="聯盟疆域地圖">' : `<div class="map-placeholder">${esc(h.mapNote)}</div>`}
</section>`;
  res.send(layout(site, '/history', '歷史與地圖', body));
});

require('./passport-routes').mount(app, { layout, pageHead, load, esc, adminOnly: auth.requireAdmin });
require('./docs-routes').mount(app, { layout, pageHead, load, esc, adminOnly: auth.requireAdmin });

app.get('/join', (_req, res) => {
  const site = load('site.json');
  const body = `${pageHead('加入我們', '成為聯盟公民,與同志們一起建設國家', 'poster-industry')}
<section class="container narrow">
  <div class="steps reveal-group">
    <div class="step"><span>1</span><div><h3>加入 Discord 伺服器</h3><p>點擊下方按鈕取得邀請,進入聯盟官方伺服器。</p></div></div>
    <div class="step"><span>2</span><div><h3>閱讀憲法與規則</h3><p>了解聯盟的基本制度與社群行為準則。</p></div></div>
    <div class="step"><span>3</span><div><h3>完成公民登記</h3><p>依伺服器指引完成登記,取得公民身份。</p></div></div>
    <div class="step"><span>4</span><div><h3>參與國家建設</h3><p>投票、提案、擔任公職,一起書寫聯盟的歷史。</p></div></div>
  </div>
  <p class="center"><a class="btn btn-gold big" href="${esc(DISCORD_INVITE)}" target="_blank" rel="noopener">☭ 立即加入 Discord</a></p>
</section>`;
  res.send(layout(site, '/join', '加入我們', body));
});


app.get('/account', async (req, res) => {
  const site = load('site.json');
  if (!req.user) return res.redirect('/auth/discord?next=/account');
  const u = req.user;
  const isAdmin = u.inGuild ? (await auth.checkGuildAdmin(u.id)).ok : false;
  const body = `${pageHead('我的帳號', '已綁定的 Discord 帳號')}
<section class="container narrow">
  <div class="profile">
    <img src="${esc(auth.avatarUrl(u))}" alt="">
    <div>
      <h2>${esc(u.globalName || u.username)}</h2>
      <p>@${esc(u.username)} · ID ${esc(u.id)}</p>
      <p>${u.inGuild ? '<span class="tag ok">已在聯盟伺服器</span>' : '<span class="tag warn">尚未加入聯盟伺服器</span>'}${isAdmin ? ' <span class="tag">管理員</span> <a href="/admin">進入後台</a> · <a href="/passport">辦理護照</a> · <a href="/docs">公文模板</a>' : ''}</p>
      ${u.nick ? `<p>伺服器暱稱:${esc(u.nick)}</p>` : ''}
      <p class="small-note">綁定時間:${esc(u.boundAt)}</p>
    </div>
  </div>
  <div class="actions">
    
    <form method="post" action="/auth/logout"><button class="btn btn-outline-dark">登出</button></form>
    <form method="post" action="/auth/unbind" onsubmit="return confirm('確定要解除綁定並刪除資料嗎?')"><button class="btn btn-outline-dark">解除綁定</button></form>
  </div>
</section>`;
  res.send(layout(site, '/account', '我的帳號', body));
});

app.get('/admin/discord', auth.requireAdmin, async (req, res) => {
  const site = load('site.json');
  const users = db.allUsers().sort((a, b) => b.lastLogin.localeCompare(a.lastLogin));
  const adminIds = new Set();
  for (const x of users.filter((x) => x.inGuild)) if ((await auth.checkGuildAdmin(x.id)).ok) adminIds.add(x.id);
  const body = `${pageHead('管理後台', '僅限管理員')}
<section class="container">
  <div class="facts">
    <div><span>已綁定帳號</span><b>${users.length}</b></div>
    <div><span>其中在伺服器內</span><b>${users.filter((x) => x.inGuild).length}</b></div>
    <div><span>管理員數</span><b>${adminIds.size}</b></div>
  </div>
  <h2 class="section-title">已登入過的管理員</h2>
  <ul class="republics">${[...adminIds].map((id) => { const x = db.getUser(id); return `<li>${esc(id)} · ${esc(x.globalName || x.username)}</li>`; }).join('') || '<li>(尚無)</li>'}</ul>
  <p class="small-note">管理員不再由環境變數指定:凡在聯盟伺服器擁有「管理員」權限(或為擁有者)者,登入後即可進後台,權限每次即時向 Discord 確認。</p>
  <h2 class="section-title">已綁定用戶</h2>
  <div class="table-wrap" tabindex="0" aria-label="已綁定用戶表，可橫向捲動"><table class="laws"><thead><tr><th></th><th>名稱</th><th>Discord ID</th><th>伺服器</th><th>綁定時間</th><th>最近登入</th></tr></thead>
  <tbody>${users.map((x) => `<tr><td><img class="mini" src="${esc(auth.avatarUrl(x))}" alt=""></td><td>${esc(x.globalName || x.username)}<br><small>@${esc(x.username)}</small></td><td>${esc(x.id)}</td><td>${x.inGuild ? '✔' : '✘'}</td><td>${esc(x.boundAt.slice(0, 10))}</td><td>${esc(x.lastLogin.slice(0, 16).replace('T', ' '))}</td></tr>`).join('') || '<tr><td colspan="6">尚無資料</td></tr>'}</tbody></table></div>
</section>`;
  res.send(layout(site, '/admin', '管理後台', body));
});

app.use((_req, res) => {
  const site = load('site.json');
  res.status(404).send(layout(site, '', '404', `${pageHead('404', '同志,您要找的頁面不存在。')}<p class="center"><a class="btn btn-red" href="/">返回首頁</a></p>`));
});

(async () => {
  try { await db.init(); }
  catch (e) {
    // 資料庫暫時連不上時不讓整站掛掉:以檔案模式啟動,並在日誌留下原因
    console.error('[db] 初始化失敗,以空資料啟動:', String(e.message).replace(/:[^@:\s]*@/, ':***@'));
  }
  app.listen(PORT, () => console.log(`USSR website running on port ${PORT} (storage: ${db.mode})`));
})();
process.on('SIGTERM', async () => { try { await db.flush(); } finally { process.exit(0); } });

// 啟動 Discord Bot
const { startBot } = require('./bot');
startBot();
require('./keepalive').start();
