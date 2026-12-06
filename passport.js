// 護照產圖:接收表單資料與照片,回傳 5 張 PNG(封面、資料頁、戶籍頁、婚姻兵役頁、備註頁)
// 版式參考蘇聯 1974 年式國內護照:深酒紅封面、燙金三段、米色內頁。國徽為公有領域(Wikimedia Commons)。
const path = require('path');
const crypto = require('crypto');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

GlobalFonts.registerFromPath(path.join(__dirname, 'fonts', 'NotoSerifTC-Bold.otf'), 'PSerif');
GlobalFonts.registerFromPath(path.join(__dirname, 'fonts', 'NotoSansTC-Bold.otf'), 'PSans');

const COVER = { w: 840, h: 1200 };
const PAGE = { w: 1200, h: 840 };
const C = { cover: '#901830', coverDark: '#6a0f22', gold: '#d9b45a', goldHi: '#f3dc92', goldLo: '#a77f2a',
            paper: '#ecd9bd', paperDark: '#d9c19b', ink: '#2a1a14', red: '#9b1c1c', stamp: '#2b3f8c' };
const SERIF = (n) => `${n}px PSerif, PSans`;
const SANS = (n) => `${n}px PSans, PSerif`;

let emblemPromise;
const emblem = () => (emblemPromise ||= loadImage(path.join(__dirname, 'public', 'img', 'emblem.svg')));

function goldGradient(ctx, x0, y0, x1, y1) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, C.goldHi); g.addColorStop(0.5, C.gold); g.addColorStop(1, C.goldLo);
  return g;
}
function fitText(ctx, text, maxW, size, fontFn) {
  let s = size; ctx.font = fontFn(s);
  while (ctx.measureText(text).width > maxW && s > 14) { s -= 1; ctx.font = fontFn(s); }
  return s;
}
function paperBg(ctx, w, h) {
  ctx.fillStyle = C.paper; ctx.fillRect(0, 0, w, h);
  // 暗角:用 10 階同心橢圓環近似平滑漸層(PNG 壓縮友善,檔案約縮小 85%,視覺等價)
  const STEPS = 10;
  for (let i = 0; i < STEPS; i++) {
    const rad = 0.30 + 0.62 * (i / (STEPS - 1));
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.ellipse(w / 2, h / 2, w * rad * 0.78, h * rad * 0.95, 0, 0, Math.PI * 2, true); ctx.clip('evenodd');
    ctx.fillStyle = `rgba(150,110,60,${(0.55 / STEPS).toFixed(4)})`; ctx.fillRect(0, 0, w, h); ctx.restore();
  }
  // 細緻防偽紋:交錯弧線
  ctx.strokeStyle = 'rgba(150,40,40,.07)'; ctx.lineWidth = 1;
  for (let y = 40; y < h; y += 22) { ctx.beginPath(); for (let x = 0; x <= w; x += 8) ctx.lineTo(x, y + Math.sin(x / 38 + y / 20) * 5); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(155,28,28,.55)'; ctx.lineWidth = 3; ctx.strokeRect(22, 22, w - 44, h - 44);
  ctx.lineWidth = 1; ctx.strokeRect(30, 30, w - 60, h - 60);
}
function title(ctx, w, text, sub) {
  ctx.textAlign = 'center'; ctx.fillStyle = C.red;
  ctx.font = SERIF(34); ctx.fillText(text, w / 2, 86);
  ctx.font = SANS(18); ctx.fillStyle = 'rgba(42,26,20,.7)'; ctx.fillText(sub, w / 2, 116);
  ctx.strokeStyle = C.red; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(w / 2 - 150, 128); ctx.lineTo(w / 2 + 150, 128); ctx.stroke();
  ctx.textAlign = 'left';
}
function field(ctx, x, y, w, label, value, size = 30) {
  ctx.fillStyle = 'rgba(42,26,20,.62)'; ctx.font = SANS(17); ctx.fillText(label, x, y);
  ctx.strokeStyle = 'rgba(42,26,20,.35)'; ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(x, y + 44); ctx.lineTo(x + w, y + 44); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = C.ink; fitText(ctx, value, w, size, SERIF); ctx.fillText(value, x, y + 36);
}
function stamp(ctx, cx, cy, r, line1, line2, rot = -0.2) {
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(rot); ctx.globalAlpha = 0.78; ctx.strokeStyle = C.stamp; ctx.fillStyle = C.stamp;
  ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, r - 10, 0, Math.PI * 2); ctx.stroke();
  ctx.textAlign = 'center'; ctx.font = SERIF(r * 0.2); fitText(ctx, line1, r * 1.5, r * 0.2, SERIF); ctx.fillText(line1, 0, -r * 0.18);
  ctx.font = SANS(r * 0.17); fitText(ctx, line2, r * 1.5, r * 0.17, SANS); ctx.fillText(line2, 0, r * 0.28);
  ctx.font = SERIF(r * 0.4); ctx.fillText('★', 0, r * 0.7 - 6);
  ctx.restore();
}
const clean = (s, n = 40) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

async function drawCover() {
  const c = createCanvas(COVER.w, COVER.h), ctx = c.getContext('2d');
  // 皮革質感底
  ctx.fillStyle = C.cover; ctx.fillRect(0, 0, COVER.w, COVER.h);
  // 對角明暗:用 16 條斜向色帶近似平滑漸層(PNG 壓縮友善,視覺等價)
  const BANDS = 16, diag = COVER.w + COVER.h;
  for (let i = 0; i < BANDS; i++) {
    const t = i / (BANDS - 1), a = t < 0.25 ? 0.07 * (1 - t / 0.25) : 0, b = t > 0.25 ? 0.28 * ((t - 0.25) / 0.75) : 0;
    ctx.fillStyle = a > 0 ? `rgba(255,255,255,${a.toFixed(3)})` : `rgba(0,0,0,${b.toFixed(3)})`;
    ctx.beginPath(); const s0 = (diag * i) / BANDS, s1 = (diag * (i + 1)) / BANDS + 1;
    ctx.moveTo(s0, 0); ctx.lineTo(s1, 0); ctx.lineTo(s1 - COVER.h, COVER.h); ctx.lineTo(s0 - COVER.h, COVER.h); ctx.closePath(); ctx.fill();
  }
  for (let i = 0; i < 2500; i++) { ctx.fillStyle = `rgba(${Math.random() < .5 ? '0,0,0' : '255,255,255'},${Math.random() * 0.045})`; ctx.fillRect(Math.random() * COVER.w, Math.random() * COVER.h, 2, 2); }
  // 書脊暗部
  const sp = ctx.createLinearGradient(0, 0, 70, 0); sp.addColorStop(0, 'rgba(0,0,0,.45)'); sp.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = sp; ctx.fillRect(0, 0, 70, COVER.h);
  // 燙金邊框
  ctx.strokeStyle = goldGradient(ctx, 0, 0, COVER.w, COVER.h); ctx.lineWidth = 5; ctx.strokeRect(46, 46, COVER.w - 92, COVER.h - 92);
  ctx.lineWidth = 2; ctx.strokeRect(60, 60, COVER.w - 120, COVER.h - 120);
  ctx.textAlign = 'center'; ctx.fillStyle = goldGradient(ctx, 0, 100, 0, 300);
  ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 2;
  ctx.font = SERIF(74); ctx.fillText('С С С Р', COVER.w / 2, 210);
  ctx.font = SERIF(34); ctx.fillText('蘇維埃社會主義共和國聯盟', COVER.w / 2, 275);
  // 國徽
  const em = await emblem(); const eh = 470, ew = eh * (em.width / em.height);
  ctx.drawImage(em, (COVER.w - ew) / 2, 335, ew, eh);
  ctx.fillStyle = goldGradient(ctx, 0, 880, 0, 1060);
  ctx.font = SERIF(92); ctx.fillText('ПАСПОРТ', COVER.w / 2, 940);
  ctx.font = SERIF(54); ctx.fillText('護 照', COVER.w / 2, 1012);
  ctx.shadowColor = 'transparent';
  return c;
}

async function drawData(d, photo) {
  const c = createCanvas(PAGE.w, PAGE.h), ctx = c.getContext('2d');
  paperBg(ctx, PAGE.w, PAGE.h); title(ctx, PAGE.w, '蘇維埃社會主義共和國聯盟 公民護照', 'СОЮЗ СОВЕТСКИХ СОЦИАЛИСТИЧЕСКИХ РЕСПУБЛИК');
  // 照片框 3:4
  const px = 78, py = 175, pw = 300, ph = 400;
  ctx.fillStyle = '#fff'; ctx.fillRect(px - 8, py - 8, pw + 16, ph + 16);
  ctx.save(); ctx.beginPath(); ctx.rect(px, py, pw, ph); ctx.clip();
  const s = Math.max(pw / photo.width, ph / photo.height), dw = photo.width * s, dh = photo.height * s;
  ctx.drawImage(photo, px + (pw - dw) / 2, py + (ph - dh) / 2, dw, dh);
  // 輕微復古色調
  ctx.fillStyle = 'rgba(120,70,30,.10)'; ctx.fillRect(px, py, pw, ph); ctx.restore();
  ctx.strokeStyle = C.ink; ctx.lineWidth = 2; ctx.strokeRect(px - 8, py - 8, pw + 16, ph + 16);
  // 照片角印
  // 鋼印半壓在照片右下角,但整顆收在照片框內,避免壓到框外文字
  ctx.save(); ctx.beginPath(); ctx.rect(px, py, pw, ph); ctx.clip(); stamp(ctx, px + pw - 52, py + ph - 52, 46, d.authority, '照片鋼印', 0.25); ctx.restore();
  ctx.fillStyle = 'rgba(42,26,20,.62)'; ctx.font = SANS(17); ctx.textAlign = 'center'; ctx.fillText('持有者照片', px + pw / 2, py + ph + 52); ctx.textAlign = 'left';
  // 欄位
  const x = 440, w = 680;
  field(ctx, x, 190, w, '姓名 / ФАМИЛИЯ, ИМЯ', d.name, 40);
  field(ctx, x, 270, 320, '性別 / ПОЛ', d.sex); field(ctx, x + 360, 270, 320, '民族 / НАЦИОНАЛЬНОСТЬ', d.nation);
  field(ctx, x, 350, 320, '出生日期 / ДАТА РОЖДЕНИЯ', d.birth); field(ctx, x + 360, 350, 320, '出生地 / МЕСТО РОЖДЕНИЯ', d.birthplace);
  field(ctx, x, 430, 320, '護照編號 / №', d.number, 34); field(ctx, x + 360, 430, 320, '簽發日期 / ДАТА ВЫДАЧИ', d.issued);
  field(ctx, x, 510, w, '簽發機關 / ВЫДАН', d.authority);
  // 簽名線
  ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, 640); ctx.lineTo(x + 340, 640); ctx.stroke();
  ctx.fillStyle = 'rgba(42,26,20,.62)'; ctx.font = SANS(16); ctx.fillText('持有者簽名 / ПОДПИСЬ ВЛАДЕЛЬЦА', x, 664);
  ctx.fillStyle = C.ink; fitText(ctx, d.name, 330, 40, SERIF); ctx.font = `italic ${ctx.font}`; ctx.fillText(d.name, x + 8, 628);
  stamp(ctx, 1010, 640, 84, '內務人民委員部', d.authority, -0.18);
  // 機器可讀風格底線
  ctx.fillStyle = 'rgba(42,26,20,.55)'; ctx.font = '22px monospace';
  const mrz = `P<SUN${d.latin}<<${'<'.repeat(24)}`.slice(0, 44); ctx.fillText(mrz, 78, 744); ctx.fillText(`${d.number.replace(/\W/g, '')}<SUN${d.birthCode}${d.sexCode}<<<<<<<<<<<<<<<`.slice(0, 44), 78, 772);
  return c;
}

function drawResidence(d) {
  const c = createCanvas(PAGE.w, PAGE.h), ctx = c.getContext('2d');
  paperBg(ctx, PAGE.w, PAGE.h); title(ctx, PAGE.w, '戶籍登記', 'ПРОПИСКА');
  field(ctx, 80, 190, 1040, '常住登記地址 / МЕСТО ЖИТЕЛЬСТВА', d.address, 36);
  field(ctx, 80, 275, 480, '所屬加盟共和國 / РЕСПУБЛИКА', d.republic); field(ctx, 640, 275, 480, '登記日期 / ДАТА ПРОПИСКИ', d.issued);
  field(ctx, 80, 360, 1040, '登記機關 / ОРГАН РЕГИСТРАЦИИ', d.authority);
  ctx.fillStyle = 'rgba(42,26,20,.62)'; ctx.font = SANS(17); ctx.fillText('歷次遷移紀錄 / ВЫПИСКА', 80, 470);
  for (let i = 0; i < 3; i++) { const y = 510 + i * 70; ctx.strokeStyle = 'rgba(42,26,20,.3)'; ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(80, y + 30); ctx.lineTo(760, y + 30); ctx.stroke(); ctx.setLineDash([]); }
  ctx.fillStyle = 'rgba(42,26,20,.5)'; ctx.font = SANS(15); ctx.fillText('(遷出時由登記機關蓋章註記)', 80, 740);
  stamp(ctx, 960, 590, 110, '戶籍登記專用章', d.authority, 0.16);
  return c;
}

function drawMarriage(d) {
  const c = createCanvas(PAGE.w, PAGE.h), ctx = c.getContext('2d');
  paperBg(ctx, PAGE.w, PAGE.h); title(ctx, PAGE.w, '婚姻狀況與兵役', 'СЕМЕЙНОЕ ПОЛОЖЕНИЕ · ВОИНСКАЯ ОБЯЗАННОСТЬ');
  ctx.fillStyle = C.red; ctx.font = SERIF(26); ctx.fillText('婚姻狀況', 80, 190);
  field(ctx, 80, 215, 480, '婚姻狀況 / СЕМЕЙНОЕ ПОЛОЖЕНИЕ', d.marital); field(ctx, 640, 215, 480, '配偶姓名 / СУПРУГ(А)', d.spouse);
  ctx.fillStyle = C.red; ctx.font = SERIF(26); ctx.fillText('兵役狀況', 80, 400);
  field(ctx, 80, 425, 480, '兵役狀況 / ВОИНСКАЯ ОБЯЗАННОСТЬ', d.military); field(ctx, 640, 425, 480, '登記機關 / ВОЕНКОМАТ', d.militaryOffice);
  stamp(ctx, 930, 640, 96, '婚姻登記處', '戶籍民政科', -0.22); stamp(ctx, 330, 650, 86, '兵役登記站', d.militaryOffice, 0.14);
  return c;
}

function drawNotes(d) {
  const c = createCanvas(PAGE.w, PAGE.h), ctx = c.getContext('2d');
  paperBg(ctx, PAGE.w, PAGE.h); title(ctx, PAGE.w, '特別註記與須知', 'ОСОБЫЕ ОТМЕТКИ');
  field(ctx, 80, 190, 480, '血型 / ГРУППА КРОВИ', d.blood); field(ctx, 640, 190, 480, '職業 / ПРОФЕССИЯ', d.job);
  field(ctx, 80, 275, 1040, '備註 / ПРИМЕЧАНИЕ', d.note, 30);
  ctx.fillStyle = C.red; ctx.font = SERIF(24); ctx.fillText('持照須知', 80, 410);
  ctx.fillStyle = C.ink; ctx.font = SANS(22);
  ['一、本護照為蘇維埃社會主義共和國聯盟公民之身分證明,屬聯盟所有。', '二、持有者年滿二十五歲與四十五歲時,須換貼新照片。', '三、遷徙或變更婚姻狀況,應於期限內向登記機關辦理註記。', '四、遺失護照須立即向所屬機關報告,偽造或塗改者依法追究。', '五、本護照為 Discord 模擬國家之虛構證件,僅供角色扮演使用。']
    .forEach((t, i) => ctx.fillText(t, 80, 462 + i * 52));
  return c;
}

const NATIONS = ['漢族', '俄羅斯族', '烏克蘭族', '白俄羅斯族', '哈薩克族', '格魯吉亞族', '亞美尼亞族', '猶太族', '韃靼族', '其他'];
const SEXES = ['男', '女'];
const MARITAL = ['未婚', '已婚', '離異', '喪偶'];
const MILITARY = ['已服役', '未服役', '免役', '現役', '預備役'];
const BLOODS = ['A', 'B', 'AB', 'O', '未登記'];

function normalize(f, now = new Date()) {
  const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
  const name = clean(f.name, 20) || '無名氏';
  const birth = /^\d{4}-\d{2}-\d{2}$/.test(f.birth || '') ? f.birth.replaceAll('-', '.') : '2000.01.01';
  const issued = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
  const number = clean(f.number, 14) || ('СС ' + String(crypto.randomInt(1000000, 9999999)));
  const sex = pick(f.sex, SEXES, '男');
  return {
    name, sex, nation: pick(f.nation, NATIONS, '其他'), birth, issued, number,
    birthplace: clean(f.birthplace, 22) || '莫斯科', authority: clean(f.authority, 22) || '聯盟內務部',
    address: clean(f.address, 40) || '莫斯科市中央區紅色大道 1 號', republic: clean(f.republic, 16) || '俄羅斯',
    marital: pick(f.marital, MARITAL, '未婚'), spouse: clean(f.spouse, 20) || '—',
    military: pick(f.military, MILITARY, '未服役'), militaryOffice: clean(f.militaryOffice, 18) || '中央兵役局',
    blood: pick(f.blood, BLOODS, '未登記'), job: clean(f.job, 18) || '公民', note: clean(f.note, 40) || '無',
    latin: 'CITIZEN', birthCode: birth.replaceAll('.', '').slice(2), sexCode: sex === '女' ? 'F' : 'M',
  };
}

async function generate(fields, photoBuffer) {
  const photo = await loadImage(photoBuffer);
  const d = normalize(fields);
  const pages = [await drawCover(), await drawData(d, photo), drawResidence(d), drawMarriage(d), drawNotes(d)];
  const names = ['01-封面', '02-資料頁', '03-戶籍頁', '04-婚姻兵役頁', '05-備註頁'];
  return pages.map((p, i) => ({ name: names[i], buf: p.toBuffer('image/png') }));
}

module.exports = { generate, normalize, NATIONS, SEXES, MARITAL, MILITARY, BLOODS };
