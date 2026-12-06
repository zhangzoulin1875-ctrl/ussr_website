// 護照辦理路由:表單頁、產圖、逐張下載、ZIP 打包。不落地保存照片與成品。
const crypto = require('crypto');
const multer = require('multer');
const { makeZip } = require('./zip');
const P = require('./passport');

const TTL = 10 * 60 * 1000;
const store = new Map();            // token -> { pages, expires }
const hits = new Map();             // ip -> [timestamps]
const MAX_STORE = 60;               // 記憶體上限:同時保留的成品組數

setInterval(() => { const now = Date.now(); for (const [k, v] of store) if (v.expires < now) store.delete(k); for (const [k, v] of hits) { const r = v.filter((t) => now - t < 60000); r.length ? hits.set(k, r) : hits.delete(k); } }, 60000).unref();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 20, fieldSize: 400 } });

// 以檔頭判斷真正的圖片格式
function sniff(b) {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length > 12 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length > 12 && b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
function limited(req) {
  const ip = req.ip || 'x', now = Date.now(); const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (arr.length >= 6) return true; arr.push(now); hits.set(ip, arr); return false;
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opts = (list, sel) => list.map((o) => `<option${o === sel ? ' selected' : ''}>${esc(o)}</option>`).join('');

function formHtml(v = {}, err = '') {
  const t = (n, label, ph, extra = '') => `<label>${label}<input name="${n}" value="${esc(v[n] || '')}" placeholder="${esc(ph)}" maxlength="40" ${extra}></label>`;
  return `
<section class="container narrow">
  ${err ? `<div class="pp-err">${esc(err)}</div>` : ''}
  <form class="pp-form" method="post" action="/passport/generate" enctype="multipart/form-data" id="ppForm">
    <h2 class="section-title">1. 上傳大頭貼</h2>
    <div class="pp-photo">
      <div class="pp-prev" id="ppPrev"><span>預覽<br><small>建議 3:4 直式正面照</small></span></div>
      <label class="pp-file">選擇照片(JPG / PNG / WebP,5 MB 內)<input type="file" name="photo" id="ppFile" accept="image/jpeg,image/png,image/webp" required></label>
    </div>
    <h2 class="section-title">2. 填寫資料</h2>
    <div class="pp-grid">
      ${t('name', '姓名', '例:張作霖', 'required maxlength="20"')}
      <label>性別<select name="sex">${opts(P.SEXES, v.sex)}</select></label>
      ${t('birth', '出生日期', '', 'type="date" required')}
      ${t('birthplace', '出生地', '例:莫斯科')}
      <label>民族<select name="nation">${opts(P.NATIONS, v.nation)}</select></label>
      ${t('republic', '所屬加盟共和國', '例:俄羅斯')}
      ${t('address', '常住地址', '例:莫斯科市中央區紅色大道 1 號')}
      ${t('job', '職業', '例:人民委員')}
      <label>婚姻狀況<select name="marital">${opts(P.MARITAL, v.marital)}</select></label>
      ${t('spouse', '配偶姓名(選填)', '')}
      <label>兵役狀況<select name="military">${opts(P.MILITARY, v.military)}</select></label>
      ${t('militaryOffice', '兵役登記機關', '例:中央兵役局')}
      <label>血型<select name="blood">${opts(P.BLOODS, v.blood)}</select></label>
      ${t('authority', '簽發機關', '例:聯盟內務部')}
      ${t('note', '備註(選填)', '')}
    </div>
    <p class="pp-tip">護照編號與簽發日期由系統自動產生。本功能僅限管理員使用,為角色扮演用虛構證件,照片與資料不會被保存。</p>
    <p class="center"><button class="btn btn-gold big" type="submit" id="ppBtn">☭ 辦理護照</button></p>
  </form>
</section>
<script>
(function(){var f=document.getElementById('ppFile'),p=document.getElementById('ppPrev');
f.addEventListener('change',function(){var x=f.files[0];if(!x)return;if(x.size>5*1024*1024){alert('照片超過 5 MB');f.value='';return;}
var r=new FileReader();r.onload=function(e){p.style.backgroundImage='url('+e.target.result+')';p.classList.add('has')};r.readAsDataURL(x)});
document.getElementById('ppForm').addEventListener('submit',function(){var b=document.getElementById('ppBtn');b.disabled=true;b.textContent='辦理中,請稍候…'});})();
</script>`;
}

function resultHtml(token, d) {
  const names = ['封面', '資料頁', '戶籍頁', '婚姻兵役頁', '備註頁'];
  return `
<section class="container">
  <div class="pp-done"><b>辦理完成</b>,護照編號 <code>${esc(d.number)}</code>。以下圖片 10 分鐘內可下載,離開頁面後請自行保存。</div>
  <p class="center"><a class="btn btn-gold big" href="/passport/zip/${token}">⬇ 打包下載全部(ZIP)</a></p>
  <div class="pp-gallery">${names.map((n, i) => `
    <figure class="pp-card${i === 0 ? ' cover' : ''}"><a href="/passport/img/${token}/${i}" target="_blank" rel="noopener"><img src="/passport/img/${token}/${i}" alt="${n}" loading="lazy"></a>
    <figcaption>${i + 1}. ${n} · <a href="/passport/img/${token}/${i}?dl=1">下載 PNG</a></figcaption></figure>`).join('')}</div>
  <p class="center"><a class="btn btn-outline-dark" href="/passport">重新辦理</a></p>
</section>`;
}

function mount(app, { layout, pageHead, load, esc: _e, adminOnly }) {
  const render = (res, status, title, sub, body) => res.status(status).send(layout(load('site.json'), '/passport', title, pageHead(title, sub) + body));

  app.get('/passport', adminOnly, (_req, res) => render(res, 200, '護照自動辦理', '上傳大頭貼、填寫資料,立即生成你的聯盟護照', formHtml()));

  app.post('/passport/generate', adminOnly, (req, res, next) => {
    if (limited(req)) return render(res, 429, '護照自動辦理', '請稍後再試', formHtml({}, '辦理太頻繁了,請一分鐘後再試。'));
    upload.single('photo')(req, res, (e) => {
      if (e) return render(res, 400, '護照自動辦理', '', formHtml(req.body, e.code === 'LIMIT_FILE_SIZE' ? '照片超過 5 MB,請壓縮後再上傳。' : '上傳失敗,請重試。'));
      next();
    });
  }, async (req, res) => {
    try {
      if (!req.file) return render(res, 400, '護照自動辦理', '', formHtml(req.body, '請選擇一張大頭貼。'));
      if (!sniff(req.file.buffer)) return render(res, 400, '護照自動辦理', '', formHtml(req.body, '檔案不是有效的 JPG / PNG / WebP 圖片。'));
      const d = P.normalize(req.body);
      const pages = await P.generate(req.body, req.file.buffer);
      if (store.size >= MAX_STORE) { const oldest = [...store.entries()].sort((a, b) => a[1].expires - b[1].expires)[0]; if (oldest) store.delete(oldest[0]); }
      const token = crypto.randomBytes(16).toString('hex');
      store.set(token, { pages, name: d.name, expires: Date.now() + TTL });
      render(res, 200, '護照辦理完成', '你的聯盟護照已生成', resultHtml(token, d));
    } catch (e) {
      console.error('[passport] 產圖失敗:', e.message);
      render(res, 422, '護照自動辦理', '', formHtml(req.body, '照片無法處理,請換一張圖片再試。'));
    }
  });

  const get = (token) => { const v = /^[a-f0-9]{32}$/.test(token) ? store.get(token) : null; return v && v.expires > Date.now() ? v : null; };

  app.get('/passport/img/:token/:i', adminOnly, (req, res) => {
    const v = get(req.params.token), i = Number(req.params.i);
    if (!v || !Number.isInteger(i) || !v.pages[i]) return res.status(404).send('檔案已過期或不存在');
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.query.dl) {
      const ZN = ['cover', 'data-page', 'residence', 'marriage-military', 'notes'];
      res.set('Content-Disposition', `attachment; filename="passport-${i + 1}-${ZN[i] || 'page'}.png"; filename*=UTF-8''${encodeURIComponent('護照-' + v.pages[i].name)}.png`);
    }
    res.send(v.pages[i].buf);
  });

  app.get('/passport/zip/:token', adminOnly, (req, res) => {
    const v = get(req.params.token); if (!v) return res.status(404).send('檔案已過期或不存在');
    res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="passport.zip"; filename*=UTF-8''${encodeURIComponent('蘇聯護照-' + v.name)}.zip` });
    const ZN = ['01-cover', '02-data-page', '03-residence', '04-marriage-military', '05-notes'];
    res.send(makeZip(v.pages.map((x, i) => ({ name: `${ZN[i] || 'page' + (i + 1)}.png`, buf: x.buf }))));
  });
}

module.exports = { mount, sniff };
