// 公文模板路由:表單頁、產圖、逐頁下載、ZIP 打包。成品只存在記憶體 10 分鐘,不落地。
// 所有端點(頁面/產圖/下載)都由 adminOnly(auth.requireAdmin)守門,且守門中介層放在任何輸入處理之前。
const crypto = require('crypto');
const express = require('express');
const { makeZip } = require('./zip');
const D = require('./docs');

const TTL = 10 * 60 * 1000;
const store = new Map();            // token -> { pages, meta, bytes, expires }
const hits = new Map();             // ip -> [timestamps]
const MAX_STORE = 60;               // 記憶體上限:同時保留的成品組數(比照護照)
const MAX_BYTES = 160 * 1024 * 1024; // 額外保險:成品總位元組上限
const RATE = 6;                     // 每 IP 每分鐘 6 次

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of store) if (v.expires < now) store.delete(k);
  for (const [k, v] of hits) { const r = v.filter((t) => now - t < 60000); r.length ? hits.set(k, r) : hits.delete(k); }
}, 60000).unref();

function limited(req) {
  const ip = req.ip || 'x', now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (arr.length >= RATE) return true;
  arr.push(now); hits.set(ip, arr); return false;
}
function totalBytes() { let n = 0; for (const v of store.values()) n += v.bytes; return n; }
function evict() {
  while (store.size >= MAX_STORE || totalBytes() > MAX_BYTES) {
    const oldest = [...store.entries()].sort((a, b) => a[1].expires - b[1].expires)[0];
    if (!oldest) break;
    store.delete(oldest[0]);
  }
}

const localEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opts = (list, sel, esc) => list.map((o) => `<option value="${esc(o[0])}"${o[0] === sel ? ' selected' : ''}>${esc(o[1])}</option>`).join('');

const PAPER_OPTS = [['standard', '標準'], ['light', '輕度泛黃'], ['heavy', '重度泛黃'], ['copy', '影印']];
const SECRET_OPTS = [['', '(無)'], ['Секретно', 'Секретно(機密)'], ['Сов. секретно', 'Сов. секретно(最高機密)'], ['Особой важности', 'Особой важности(特別重要)']];

function formHtml(type, v = {}, err = '') {
  const T = D.TYPES[type], L = D.LIMITS, esc = localEsc;
  const t = (n, label, ph, extra = '', max = L[n]) => `<label>${label}<input name="${n}" value="${esc(v[n] || '')}" placeholder="${esc(ph)}" maxlength="${max}" ${extra}></label>`;
  const ta = (n, label, ph, rows = 5) => `<label class="full">${label}<textarea name="${n}" rows="${rows}" maxlength="${L[n]}" placeholder="${esc(ph)}">${esc(v[n] || '')}</textarea></label>`;
  const today = new Date().toISOString().slice(0, 10);
  const second = T.signers > 1 ? `
      ${t('position2', '第二簽署人職稱', T.defPos2 || '')}
      ${t('name2', '第二簽署人姓名縮寫', T.defName2 || '')}` : '';
  return `
<section class="container narrow">
  ${err ? `<div class="pp-err">${esc(err)}</div>` : ''}
  <form class="pp-form" method="post" action="/docs/${T.id}/generate" id="docForm">
    <h2 class="section-title">${esc(T.zh)} · ${esc(T.ru)}</h2>
    <p class="pp-tip">版面:${esc(T.desc)}</p>
    <div class="pp-grid">
      ${t('org', '機關名稱(可中文或俄文)', T.defOrg)}
      ${t('place', '地點', T.defPlace)}
      <label>日期(自動轉俄文月份)<input type="date" name="date" value="${esc(v.date || today)}" required></label>
      ${t('number', '編號', '123')}
      ${t('title', '標題(不含「О」前綴,系統自動加)', 'мерах по улучшению работы')}
      ${t('position', '簽署人職稱', T.defPos)}
      ${t('name', '簽署人姓名縮寫', T.defName)}${second}
      <label>密級標記(選填)<select name="secret">${opts(SECRET_OPTS, v.secret || '', esc)}</select></label>
      ${t('copy', '副本號 Экз. №(選填)', '1')}
      <label>紙色<select name="paper">${opts(PAPER_OPTS, v.paper || 'standard', esc)}</select></label>
    </div>
    ${T.preamble ? ta('preamble', '前言(首行縮排 5 字元)', 'В целях улучшения …', 3) : ''}
    ${T.bodyKind === 'clauses'
      ? ta('body', '條款(每行一條,系統自動加 1. 2. 3.)', 'Утвердить …\nОбязать …', 8)
      : ta('body', '正文(第三人稱)', 'Справка выдана в том, что …', 8)}
    <p class="pp-tip">成品只保留在記憶體 10 分鐘,請儘早下載。此為角色扮演用的虛構公文,不具任何法律效力。</p>
    <p class="center"><button class="btn btn-gold big" type="submit" id="docBtn">☭ 產出${esc(T.zh)}</button></p>
  </form>
</section>
<script>
(function(){var f=document.getElementById('docForm');f.addEventListener('submit',function(){var b=document.getElementById('docBtn');b.disabled=true;b.textContent='產圖中,請稍候…'});})();
</script>`;
}

function resultHtml(token, meta, pages) {
  const zh = D.TYPES[meta.type].zh;
  const dl = pages.map((p, i) => `
    <figure class="pp-card"><a href="/docs/img/${token}/${i}" target="_blank" rel="noopener"><img src="/docs/img/${token}/${i}" alt="第 ${i + 1} 頁" loading="lazy"></a>
    <figcaption>第 ${i + 1} 頁 · <a href="/docs/img/${token}/${i}?dl=1">下載 PNG</a></figcaption></figure>`).join('');
  return `
<section class="container">
  <div class="pp-done"><b>已產出</b>${localEsc(zh)} · <code>${localEsc(meta.date)}</code> · <code>№ ${localEsc(meta.number)}</code> · 共 ${pages.length} 頁。
  ${meta.title ? `<br>標題:${localEsc(meta.title)}` : ''}
  以下圖片 10 分鐘內可下載,離開頁面後請自行保存。</div>
  ${pages.length > 1 ? `<p class="center"><a class="btn btn-gold big" href="/docs/zip/${token}">⬇ 打包下載全部(ZIP)</a></p>` : ''}
  <div class="pp-gallery">${dl}</div>
  <p class="center"><a class="btn btn-outline-dark" href="/docs/${meta.type}">再產一份</a> <a class="btn btn-outline-dark" href="/docs">回公文系統</a></p>
</section>`;
}

function indexHtml() {
  const esc = localEsc;
  return `
<section class="container narrow">
  <div class="cards reveal-group">${Object.values(D.TYPES).map((T) => `
    <article class="card"><h3>${esc(T.zh)} · ${esc(T.ru)}</h3><p>${esc(T.desc)}</p>
    <p class="center"><a class="btn btn-red" href="/docs/${T.id}">填寫${esc(T.zh)}</a></p></article>`).join('')}</div>
  <p class="small-note">版面依 ГОСТ 6.39-72(左 35mm/右 8mm/上 20mm/下 19mm)與 ГОСТ 6.38-90(定位停點、簽署欄),
  打字機字距 2.6mm、每行 64 字元、正文 1.5 行距。成品只存在記憶體 10 分鐘。</p>
</section>`;
}

function mount(app, { layout, pageHead, load, esc: _esc, adminOnly }) {
  const esc = _esc || localEsc;
  const render = (res, status, title, sub, body) => res.status(status).send(layout(load('site.json'), '/docs', title, pageHead(title, sub) + body));
  const urlencoded = express.urlencoded({ extended: false, limit: '64kb' });

  // 首頁:四種文種
  app.get('/docs', adminOnly, (_req, res) => render(res, 200, '公文模板系統', '蘇聯時期四種標準公文,填入內容即產出 300dpi PNG', indexHtml()));

  // 各文種表單
  app.get('/docs/:type', adminOnly, (req, res) => {
    const T = D.TYPES[req.params.type];
    if (!T) return render(res, 404, '找不到文種', '', '<section class="container narrow"><p class="center">沒有這個文種。<a href="/docs">回公文系統</a></p></section>');
    render(res, 200, `${T.zh} · ${T.ru}`, T.desc, formHtml(T.id));
  });

  // 產圖:守門 → 限流 → 解析表單 → 驗證 → 產圖(不落地)
  app.post('/docs/:type/generate', adminOnly, (req, res, next) => {
    const T = D.TYPES[req.params.type];
    if (!T) return res.status(404).send('not found');
    if (limited(req)) return render(res, 429, `${T.zh} · ${T.ru}`, '請稍後再試', formHtml(T.id, {}, '產圖太頻繁了,請一分鐘後再試。'));
    urlencoded(req, res, (e) => {
      if (e) return render(res, 413, `${T.zh} · ${T.ru}`, '', formHtml(T.id, {}, '輸入內容過大,已拒絕。'));
      next();
    });
  }, async (req, res) => {
    const T = D.TYPES[req.params.type];
    const body = req.body || {};
    try {
      const out = await D.generate(T.id, body);
      evict();
      const token = crypto.randomBytes(16).toString('hex');
      const bytes = out.pages.reduce((a, p) => a + p.buf.length, 0);
      store.set(token, { pages: out.pages, meta: out.meta, bytes, expires: Date.now() + TTL });
      render(res, 200, '公文產出完成', `${T.zh}已生成`, resultHtml(token, out.meta, out.pages));
    } catch (e) {
      if (e instanceof D.InputError) return render(res, 400, `${T.zh} · ${T.ru}`, '', formHtml(T.id, body, e.message));
      console.error('[docs] 產圖失敗:', e && e.stack || e);
      render(res, 500, `${T.zh} · ${T.ru}`, '', formHtml(T.id, body, '產圖失敗,請稍後再試。'));
    }
  });

  const get = (token) => {
    const v = /^[a-f0-9]{32}$/.test(String(token)) ? store.get(token) : null;
    return v && v.expires > Date.now() ? v : null;
  };

  app.get('/docs/img/:token/:i', adminOnly, (req, res) => {
    const v = get(req.params.token), i = Number(req.params.i);
    if (!v || !Number.isInteger(i) || !v.pages[i]) return res.status(404).send('檔案已過期或不存在');
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.query.dl) res.set('Content-Disposition', `attachment; filename="${v.pages[i].name}.png"`);
    res.send(v.pages[i].buf);
  });

  app.get('/docs/zip/:token', adminOnly, (req, res) => {
    const v = get(req.params.token);
    if (!v) return res.status(404).send('檔案已過期或不存在');
    const slug = String(v.meta.type).replace(/[^a-z]/g, '') || 'doc';
    res.set({
      'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${slug}-${v.pages.length}p.zip"`,
    });
    res.send(makeZip(v.pages.map((p) => ({ name: `${p.name}.png`, buf: p.buf }))));
  });
}

module.exports = { mount, TTL, MAX_STORE, RATE };
