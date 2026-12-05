const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DISCORD_INVITE = process.env.DISCORD_INVITE || 'https://discord.gg/your-invite-code';

const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', f), 'utf8'));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NAV = [
  ['/', '首頁'],
  ['/government', '政府架構'],
  ['/constitution', '憲法法律'],
  ['/news', '新聞公告'],
  ['/history', '歷史地圖'],
  ['/join', '加入我們'],
];

function layout(site, active, title, body) {
  const nav = NAV.map(([href, label]) =>
    `<a href="${href}" class="${href === active ? 'active' : ''}">${label}</a>`).join('');
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | ${esc(site.name)}</title>
<meta name="description" content="${esc(site.name)}官方網站:Discord 模擬國家,政治模擬與角色扮演社群。">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' fill='%23b30000'/><text x='50' y='72' font-size='64' text-anchor='middle' fill='%23ffd700'>☭</text></svg>">
<link rel="stylesheet" href="/css/style.css">
</head>
<body>
<header class="topbar">
  <a class="brand" href="/"><span class="star">☭</span><span><strong>${esc(site.abbr)}</strong><small>${esc(site.name)}</small></span></a>
  <button class="menu-btn" aria-label="選單" onclick="document.body.classList.toggle('nav-open')">☰</button>
  <nav>${nav}</nav>
</header>
<main>${body}</main>
<footer>
  <div class="footer-star">☭</div>
  <p class="motto">${esc(site.motto)}</p>
  <p class="small">本站為 Discord 模擬國家的虛構設定,不代表任何現實政治立場。</p>
  <p class="small">© ${new Date().getFullYear()} ${esc(site.name)}</p>
</footer>
<script src="/js/main.js"></script>
</body>
</html>`;
}

const pageHead = (t, sub) => `<section class="page-head"><h1>${esc(t)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</section>`;

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

app.get('/healthz', (_req, res) => res.send('ok'));

app.get('/', (_req, res) => {
  const site = load('site.json');
  const news = load('news.json').slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  const body = `
<section class="hero">
  <div class="hero-star">☭</div>
  <h1>${esc(site.name)}</h1>
  <p class="hero-motto">${esc(site.motto)}</p>
  <div class="hero-actions">
    <a class="btn btn-gold" href="${esc(DISCORD_INVITE)}" target="_blank" rel="noopener">加入 Discord</a>
    <a class="btn btn-outline" href="/constitution">閱讀憲法</a>
  </div>
</section>
<section class="container">
  <h2 class="section-title">國家簡介</h2>
  <div class="about">${site.about.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
  <div class="facts">
    <div><span>首都</span><b>${esc(site.capital)}</b></div>
    <div><span>建國</span><b>${esc(site.founded)}</b></div>
    <div><span>政體</span><b>${esc(site.government)}</b></div>
    <div><span>語言</span><b>${esc(site.language)}</b></div>
    <div><span>貨幣</span><b>${esc(site.currency)}</b></div>
    <div><span>國歌</span><b>${esc(site.anthem)}</b></div>
  </div>
  <h2 class="section-title">立國三柱</h2>
  <div class="cards">${site.pillars.map((p) => `<article class="card"><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></article>`).join('')}</div>
  <h2 class="section-title">最新公告</h2>
  <div class="news-list">${news.map(newsItem).join('')}</div>
  <p class="center"><a class="btn btn-red" href="/news">查看全部公告</a></p>
</section>`;
  res.send(layout(site, '/', '首頁', body));
});

function newsItem(n) {
  return `<article class="news"><div class="news-meta"><span class="tag">${esc(n.category)}</span><time>${esc(n.date)}</time></div><h3>${esc(n.title)}</h3><p>${esc(n.body)}</p></article>`;
}

app.get('/government', (_req, res) => {
  const site = load('site.json');
  const g = load('government.json');
  const body = `${pageHead('政府與政體架構', g.intro)}
<section class="container">
  <h2 class="section-title">權力機關</h2>
  <div class="org-chart">${g.organs.map((o) => `<div class="org-node"><small>${esc(o.role)}</small><h3>${esc(o.name)}</h3><p>${esc(o.desc)}</p></div>`).join('<div class="org-arrow">▼</div>')}</div>
  <h2 class="section-title">主要職位</h2>
  <div class="cards">${g.positions.map((p) => `<article class="card"><h3>${esc(p.title)}</h3><p class="holder">現任:${esc(p.holder)}</p><p>${esc(p.desc)}</p></article>`).join('')}</div>
  <h2 class="section-title">人民委員部</h2>
  <div class="cards">${g.commissariats.map((c) => `<article class="card"><h3>${esc(c.name)}</h3><p>${esc(c.desc)}</p></article>`).join('')}</div>
  <h2 class="section-title">加盟共和國</h2>
  <ul class="republics">${g.republics.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
</section>`;
  res.send(layout(site, '/government', '政府與政體架構', body));
});

app.get('/constitution', (_req, res) => {
  const site = load('site.json');
  const c = load('constitution.json');
  const body = `${pageHead(c.title)}
<section class="container narrow">
  <blockquote class="preamble">${esc(c.preamble)}</blockquote>
  ${c.chapters.map((ch) => `<h2 class="section-title">${esc(ch.name)}</h2><ol class="articles">${ch.articles.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>`).join('')}
  <h2 class="section-title">現行法令</h2>
  <table class="laws"><thead><tr><th>編號</th><th>名稱</th><th>日期</th><th>摘要</th></tr></thead>
  <tbody>${c.laws.map((l) => `<tr><td>${esc(l.id)}</td><td>${esc(l.title)}</td><td>${esc(l.date)}</td><td>${esc(l.summary)}</td></tr>`).join('')}</tbody></table>
</section>`;
  res.send(layout(site, '/constitution', '憲法與法律', body));
});

app.get('/news', (_req, res) => {
  const site = load('site.json');
  const news = load('news.json').slice().sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const body = `${pageHead('新聞公告', '聯盟最新消息與官方公告')}
<section class="container narrow"><div class="news-list">${news.map(newsItem).join('')}</div></section>`;
  res.send(layout(site, '/news', '新聞公告', body));
});

app.get('/history', (_req, res) => {
  const site = load('site.json');
  const h = load('history.json');
  const hasMap = fs.existsSync(path.join(__dirname, 'public', 'img', 'map.png'));
  const body = `${pageHead('歷史與地圖', h.intro)}
<section class="container narrow">
  <h2 class="section-title">大事記</h2>
  <div class="timeline">${h.timeline.map((t) => `<div class="tl-item"><div class="tl-date">${esc(t.date)}</div><div class="tl-body"><h3>${esc(t.title)}</h3><p>${esc(t.text)}</p></div></div>`).join('')}</div>
  <h2 class="section-title">疆域地圖</h2>
  ${hasMap ? '<img class="map" src="/img/map.png" alt="聯盟疆域地圖">' : `<div class="map-placeholder">${esc(h.mapNote)}</div>`}
</section>`;
  res.send(layout(site, '/history', '歷史與地圖', body));
});

app.get('/join', (_req, res) => {
  const site = load('site.json');
  const body = `${pageHead('加入我們', '成為聯盟公民,與同志們一起建設國家')}
<section class="container narrow">
  <div class="steps">
    <div class="step"><span>1</span><div><h3>加入 Discord 伺服器</h3><p>點擊下方按鈕取得邀請,進入聯盟官方伺服器。</p></div></div>
    <div class="step"><span>2</span><div><h3>閱讀憲法與規則</h3><p>了解聯盟的基本制度與社群行為準則。</p></div></div>
    <div class="step"><span>3</span><div><h3>完成公民登記</h3><p>依伺服器指引完成登記,取得公民身份。</p></div></div>
    <div class="step"><span>4</span><div><h3>參與國家建設</h3><p>投票、提案、擔任公職,一起書寫聯盟的歷史。</p></div></div>
  </div>
  <p class="center"><a class="btn btn-gold big" href="${esc(DISCORD_INVITE)}" target="_blank" rel="noopener">☭ 立即加入 Discord</a></p>
</section>`;
  res.send(layout(site, '/join', '加入我們', body));
});

app.use((_req, res) => {
  const site = load('site.json');
  res.status(404).send(layout(site, '', '404', `${pageHead('404', '同志,您要找的頁面不存在。')}<p class="center"><a class="btn btn-red" href="/">返回首頁</a></p>`));
});

app.listen(PORT, () => console.log(`USSR website running on port ${PORT}`));
