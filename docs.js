// 公文模板產圖:ПРИКАЗ / ПОСТАНОВЛЕНИЕ / УКАЗ / СПРАВКА 四種蘇聯公文,輸出 A4 300dpi PNG。
// 版面依 ГОСТ 6.39-72(左 35mm / 右 8mm / 上 20mm / 下 19mm)、ГОСТ 6.38-90(定位停點、簽署欄),
// 打字機字距 2.6mm、行基距 4.25mm、正文 1.5 行距 6.4mm、每行 64 字元(中文算 2 字元)。
const path = require('path');
const crypto = require('crypto');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

GlobalFonts.registerFromPath(path.join(__dirname, 'fonts', 'ofl', 'PTMono-Regular.ttf'), 'DocMono');
GlobalFonts.registerFromPath(path.join(__dirname, 'fonts', 'ofl', 'PTSerif-Regular.ttf'), 'DocSerif');
GlobalFonts.registerFromPath(path.join(__dirname, 'fonts', 'ofl', 'PTSerif-Bold.ttf'), 'DocSerifBold');
GlobalFonts.registerFromPath(path.join(__dirname, 'fonts', 'NotoSerifTC-Bold.otf'), 'CJK');

// ── 幾何(A4 300dpi,1mm = 11.8110px)──
const MM = 300 / 25.4;
const W = 2480, H = 3508;
const LEFT = 413;                  // 35mm
const RIGHT = 2386;                // 210 - 8mm = 202mm
const TOP = 236;                   // 20mm
const BOTTOM = 3284;               // H - 19mm
const TW = 2.6 * MM;               // 30.7087px = 一個打字機字元格
const LINE = 4.25 * MM;            // 50.20px 單行基距
const BODY = 6.4 * MM;             // 75.59px 正文 1.5 行距
const CELLS = 64;                  // 每行字元格上限
const MONO = TW / 0.6;             // PT Mono 步進 = 0.6em → 51.18px
const CJKSZ = 46;                  // 中文字級(格寬 2 字元 = 61.4px)
const CX = Math.round((LEFT + RIGHT) / 2);   // 文字區中心 1400
const FIRST = TOP + 40;            // 首行基線 276(字頂約在 240,貼齊上邊界)

const INK = '#1E1A14';
const PURPLE = '#7E5593';
const PAPERS = { standard: '#F2E6C9', light: '#F7EFD9', heavy: '#E8D5AC', copy: '#FCFCFA' };
const PAPER_ZH = { standard: '標準', light: '輕度泛黃', heavy: '重度泛黃', copy: '影印' };

// ── 輸入限制 ──
const LIMITS = { org: 160, number: 24, place: 64, title: 160, preamble: 900, body: 6000, position: 160, name: 64, position2: 160, name2: 64, secret: 32, copy: 8 };
const SECRET_LEVELS = ['', 'Секретно', 'Сов. секретно', 'Особой важности'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const TYPES = {
  prikaz: {
    id: 'prikaz', ru: 'ПРИКАЗ', zh: '命令',
    desc: 'герб → 機關名 → ПРИКАЗ → 日期/編號 → 城市 → 標題 → 前言 → ПРИКАЗЫВАЮ: → 編號條款 → 簽署欄 → 圓章',
    defOrg: 'СОЮЗ СОВЕТСКИХ СОЦИАЛИСТИЧЕСКИХ РЕСПУБЛИК', defPlace: 'г. Москва',
    defPos: 'Министр', defName: 'Б.В. Петровский', signers: 1, bodyKind: 'clauses', preamble: true,
  },
  postanovlenie: {
    id: 'postanovlenie', ru: 'ПОСТАНОВЛЕНИЕ', zh: '決議',
    desc: '機關名 → ПОСТАНОВЛЕНИЕ → от 日期 г. № N → Москва, Кремль → 標題 →「…постановляет:」→ 編號條款 → 雙簽名 → 圓章',
    defOrg: 'СОЮЗ СОВЕТСКИХ СОЦИАЛИСТИЧЕСКИХ РЕСПУБЛИК', defPlace: 'Москва, Кремль',
    defPos: 'Председатель Совета Министров Союза ССР', defName: 'Н. Рыжков',
    defPos2: 'Управляющий Делами Совета Министров СССР', defName2: 'М. Смиртюков',
    signers: 2, bodyKind: 'clauses', preamble: false,
  },
  ukaz: {
    id: 'ukaz', ru: 'УКАЗ', zh: '法令',
    desc: 'герб → ПРЕЗИДИУМ … → УКАЗ(最大字級)→ от 日期 г. № N → Москва, Кремль → 標題 → 正文 → 雙簽名 → 圓章',
    defOrg: 'ПРЕЗИДИУМ ВЕРХОВНОГО СОВЕТА СССР', defPlace: 'Москва, Кремль',
    defPos: 'Председатель Президиума Верховного Совета СССР', defName: 'Н.В. Подгорный',
    defPos2: 'Секретарь Президиума Верховного Совета СССР', defName2: 'М.П. Георгадзе',
    signers: 2, bodyKind: 'body', preamble: false,
  },
  spravka: {
    id: 'spravka', ru: 'СПРАВКА', zh: '證明',
    desc: '角式機關名方框(左上)→ СПРАВКА → 日期/№ → 城市 → 標題(可無)→ 正文 → 簽署欄 → М.П. 與圓章壓職稱',
    defOrg: 'СОЮЗ СОВЕТСКИХ СОЦИАЛИСТИЧЕСКИХ РЕСПУБЛИК', defPlace: 'г. Москва',
    defPos: 'Начальник отдела', defName: 'И.И. Иванов',
    signers: 1, bodyKind: 'body', preamble: false,
  },
};

// ── 小工具 ──
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function isWide(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x1100 && c <= 0x115F) || (c >= 0x2E80 && c <= 0x303E) || (c >= 0x3041 && c <= 0x33FF) ||
    (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xA000 && c <= 0xA4CF) ||
    (c >= 0xAC00 && c <= 0xD7A3) || (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFE30 && c <= 0xFE4F) ||
    (c >= 0xFF00 && c <= 0xFF60) || (c >= 0xFFE0 && c <= 0xFFE6) || c > 0xFFFF;
}
const cells = (s) => { let n = 0; for (const ch of String(s)) n += isWide(ch) ? 2 : 1; return n; };

// 依字元格寬換行(空白處斷行;超長單字硬切;中文可任意斷)
function wrapCells(text, maxCells, indent = 0) {
  const lines = [];
  const paras = String(text == null ? '' : text).replace(/\r/g, '').split('\n');
  let first = true;
  for (const p of paras) {
    if (!p.trim()) { lines.push(''); first = false; continue; }
    let cur = '', curCells = 0;
    let lim = first ? maxCells - indent : maxCells;
    const words = p.split(/(\s+)/).filter(Boolean);
    for (let w of words) {
      let wc = cells(w);
      if (curCells + wc <= lim) { cur += w; curCells += wc; continue; }
      if (/^\s+$/.test(w)) { if (cur) { lines.push(cur); cur = ''; curCells = 0; lim = maxCells; } continue; }
      if (cur.trim()) { lines.push(cur); cur = ''; curCells = 0; lim = maxCells; }
      while (wc > lim) {
        let s = '', n = 0;
        for (const ch of w) { const k = isWide(ch) ? 2 : 1; if (n + k > lim) break; s += ch; n += k; }
        if (!s) break;
        lines.push(s); w = w.slice(s.length); wc = cells(w);
      }
      cur = w; curCells = wc;
    }
    if (cur.trim() || lines.length === 0) lines.push(cur);
    first = false;
  }
  return lines.map((l, i) => (i === 0 && indent ? ' '.repeat(indent) + l : l));
}

// ── 紙張 ──
let noiseTile = null;
function paper(ctx, color, copyMode, rnd) {
  ctx.fillStyle = color; ctx.fillRect(0, 0, W, H);
  if (!noiseTile) {
    const N = 64, B = 2, fixed = mulberry32(0xC0FFEE);
    const t = createCanvas(N, N), tc = t.getContext('2d');
    const img = tc.createImageData(N, N);
    for (let y = 0; y < N; y += B) for (let x = 0; x < N; x += B) {
      const dark = fixed() < 0.5, a = Math.floor(fixed() * (dark ? 5 : 4));   // ±3 級雜訊
      for (let dy = 0; dy < B; dy++) for (let dx = 0; dx < B; dx++) {
        const i = ((y + dy) * N + (x + dx)) * 4;
        img.data[i] = dark ? 40 : 255; img.data[i + 1] = dark ? 30 : 250; img.data[i + 2] = dark ? 20 : 235; img.data[i + 3] = a;
      }
    }
    tc.putImageData(img, 0, 0); noiseTile = t;
  }
  ctx.save();
  ctx.globalAlpha = copyMode ? 0.35 : 1;
  const pat = ctx.createPattern(noiseTile, 'repeat');
  ctx.fillStyle = pat; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  // 極淡褐色斑
  const spots = copyMode ? 3 : 16;
  for (let i = 0; i < spots; i++) {
    const x = rnd() * W, y = rnd() * H, r = 40 + rnd() * 150;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(217,196,155,${(0.04 + rnd() * 0.04).toFixed(3)})`);
    g.addColorStop(1, 'rgba(217,196,155,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  // 輕微漸暈
  for (let i = 0; i < 8; i++) {
    const rad = 0.32 + 0.62 * (i / 7);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H);
    ctx.ellipse(W / 2, H / 2, W * rad * 0.8, H * rad * 0.95, 0, 0, Math.PI * 2, true);
    ctx.clip('evenodd');
    ctx.fillStyle = 'rgba(150,115,65,0.008)'; ctx.fillRect(0, 0, W, H); ctx.restore();
  }
  // 摺痕
  ctx.strokeStyle = copyMode ? 'rgba(120,110,95,0.03)' : 'rgba(140,110,70,0.035)';
  ctx.lineWidth = 2;
  for (const fy of [H * 0.34, H * 0.66]) { ctx.beginPath(); ctx.moveTo(0, fy); ctx.lineTo(W, fy + 3); ctx.stroke(); }
}

// ── 打字機文字 ──
function typeAt(ctx, str, cell, y, alpha, rnd) {
  let col = cell;
  for (const ch of String(str)) {
    if (ch === ' ' || ch === '\t') { col += 1; continue; }
    const wide = isWide(ch);
    const size = wide ? CJKSZ : MONO;
    ctx.font = `${size}px DocMono, CJK`;
    let jx = (rnd() - 0.5) * 1.0; const jy = (rnd() - 0.5) * 1.0;   // 逐字 ±0.5px 抖動
    let x = LEFT + col * TW + jx + (wide ? (2 * TW - CJKSZ) / 2 : 0);
    if (x < LEFT) x = LEFT;                                          // 不得越過左邊界
    ctx.fillStyle = INK;
    ctx.globalAlpha = alpha; ctx.fillText(ch, x, y + jy);
    ctx.globalAlpha = alpha * 0.3; ctx.fillText(ch, x + 0.55, y + jy + 0.4);   // 0.3–0.6px 模糊
    col += wide ? 2 : 1;
  }
  ctx.globalAlpha = 1;
  return col;
}

// 比例字體(襯線)置中,逐字加字距
function centerSpaced(ctx, text, y, font, spacing, centerX = CX) {
  ctx.font = font;
  const chars = [...String(text)];
  const ws = chars.map((c) => ctx.measureText(c).width);
  const total = ws.reduce((a, b) => a + b, 0) + spacing * Math.max(0, chars.length - 1);
  let x = centerX - total / 2;
  ctx.fillStyle = INK; ctx.globalAlpha = 0.92;
  chars.forEach((c, i) => { ctx.fillText(c, x, y); x += ws[i] + spacing; });
  ctx.globalAlpha = 1;
  return total;
}

// ── 文件繪製器 ──
class Doc {
  constructor(paperColor, seed) {
    this.paperColor = paperColor; this.copy = paperColor === PAPERS.copy;
    this.rnd = mulberry32(seed);
    this.pages = []; this.y = FIRST;
    this.newPage();
  }
  newPage() {
    const c = createCanvas(W, H), ctx = c.getContext('2d');
    paper(ctx, this.paperColor, this.copy, this.rnd);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    this.pages.push({ c, ctx });
    this.ctx = ctx; this.y = FIRST;
  }
  get pageNo() { return this.pages.length; }
  room(h) { return this.y + h <= BOTTOM; }
  need(h) { if (!this.room(h)) this.newPage(); }
  gap(px) { this.y += px; }

  line(str, { cell = 0, step = BODY, alpha = 0.9 } = {}) {
    if (this.y > BOTTOM) this.newPage();
    typeAt(this.ctx, str, cell, this.y, alpha, this.rnd);
    this.y += step;
    return this.y;
  }
  // 置中的打字機行(以字元格對齊)
  centerLine(str, { step = BODY, alpha = 0.9, extraCells = 0 } = {}) {
    const n = cells(str);
    const start = Math.max(0, Math.round((CELLS - n - extraCells) / 2));
    return this.line(str, { cell: start, step, alpha });
  }
  // 右緣對齊(RIGHT)
  rightLine(str, { step = BODY, alpha = 0.9 } = {}) {
    const n = cells(str);
    return this.line(str, { cell: Math.max(0, CELLS - n), step, alpha });
  }
  para(text, { indent = 0, step = BODY, alpha = 0.9, maxCells = CELLS } = {}) {
    for (const ln of wrapCells(text, maxCells, indent)) {
      if (!ln) { this.y += step * 0.5; continue; }
      this.line(ln, { step, alpha });
    }
  }
  clauses(text) {
    const items = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    items.forEach((it, i) => {
      const prefix = `${i + 1}. `;
      const lines = wrapCells(it, CELLS - 3);
      lines.forEach((ln, j) => this.line((j === 0 ? prefix : '   ') + ln));
      this.y += 6;
    });
  }
  // 襯線抬頭(機關名),全大寫、置中、字距 +2px,單行 ≤ 28 字元
  orgBlock(name, { size = 50, gap = 24, maxCells = 28 } = {}) {
    const lines = wrapCells(String(name).toUpperCase(), maxCells);
    for (const ln of lines) {
      this.need(size * 1.3);
      centerSpaced(this.ctx, ln, this.y, `${size}px DocSerifBold, CJK`, 2);
      this.y += Math.round(size * 1.28);
    }
    this.y += gap;
  }
  // 文種名:大寫、置中、字距放大
  kindBlock(name, { size = 64, spacingEm = 0.12, gap = 18 } = {}) {
    this.need(size * 1.4);
    centerSpaced(this.ctx, String(name).toUpperCase(), this.y, `${size}px DocMono, CJK`, size * spacingEm);
    this.y += Math.round(size * 1.34) + gap;
  }
  emblemBlock(sizeMm = 20) {
    const em = EMBLEM; if (!em) return;
    const eh = sizeMm * MM, ew = eh * (em.width / em.height);
    this.ctx.drawImage(em, CX - ew / 2, this.y - 40, ew, eh);
    this.y += Math.round(eh) + 26;
  }
  // 日期(左)與 № 編號(右)同一行
  dateRow(dateText, number, { step = LINE * 1.25 } = {}) {
    this.need(step);
    typeAt(this.ctx, dateText, 0, this.y, 0.9, this.rnd);
    const n = `№ ${number}`;
    typeAt(this.ctx, n, Math.max(0, CELLS - cells(n)), this.y, 0.9, this.rnd);
    this.y += step;
  }
  titleBlock(title) {
    if (!title) return;
    for (const ln of wrapCells(title, 28)) {
      this.line(ln, { step: BODY });
    }
    this.y += 8;
  }
  signBlock(signers, { stamp = true, mlp = false } = {}) {
    const blocks = signers.filter((s) => s && (s.position || s.name));
    if (!blocks.length) return;
    const rows = blocks.map((s) => wrapCells(s.position || '', 40));
    const h = rows.reduce((a, r) => a + r.length, 0) * LINE + (blocks.length - 1) * BODY + (mlp ? LINE : 0);
    this.need(h + 30);
    let lastBase = this.y;
    blocks.forEach((s, i) => {
      const lines = rows[i];
      const base = this.y + (lines.length - 1) * LINE;
      lines.forEach((ln, j) => { if (ln) typeAt(this.ctx, ln, 0, this.y + j * LINE, 0.9, this.rnd); });
      this.y = base + LINE;
      lastBase = base;
      scrawl(this.ctx, LEFT + 34 * TW, base - 10, 430, 52, this.rnd);
      if (s.name) typeAt(this.ctx, s.name, 48, base, 0.95, this.rnd);
      if (i < blocks.length - 1) this.y += BODY * 0.95;
    });
    if (mlp) {
      this.line('М.П.', { step: LINE });
    }
    this.signBaselines = this.signBaselines || [];
    this.signBaselines.push({ page: this.pages.length, baseline: Math.round(lastBase) });
    if (stamp) {
      // 圓章壓在職稱與簽名上(中心約在職稱最後一行的上一行高度),整顆收在邊距內
      const R = 20 * MM;
      const cy = Math.max(TOP + R, lastBase - 70);
      drawStamp(this.ctx, Math.max(LEFT + R, LEFT + 520), cy, R, stampRingText(this.orgName), 'С С С Р');
    }
    this.y += 26;
  }
}

// ── 手寫簽名(紫色連筆)──
function scrawl(ctx, x, y, w, h, rnd) {
  ctx.save();
  ctx.strokeStyle = PURPLE; ctx.globalAlpha = 0.62;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const n = 2 + Math.floor(rnd() * 2);
  for (let k = 0; k < n; k++) {
    ctx.lineWidth = 3 + rnd() * 1.6;
    let px = x + rnd() * w * 0.18, py = y - h * (0.2 + rnd() * 0.8);
    ctx.beginPath(); ctx.moveTo(px, py);
    const seg = 2 + Math.floor(rnd() * 3);
    for (let s = 0; s < seg; s++) {
      const nx = px + (w / seg) * (0.55 + rnd() * 0.6);
      const ny = y - h * (rnd() * 0.95);
      ctx.bezierCurveTo(px + (w / seg) * 0.35, py - h * (rnd() - 0.1), nx - (w / seg) * 0.35, ny + h * (rnd() - 0.1), nx, ny);
      px = nx; py = ny;
    }
    ctx.stroke();
  }
  // 收筆長撇
  ctx.lineWidth = 2.4; ctx.beginPath();
  ctx.moveTo(x + w * 0.55, y - h * 0.55);
  ctx.bezierCurveTo(x + w * 0.8, y - h * 0.1, x + w * 1.02, y - h * 0.25, x + w * 1.12, y + h * 0.1);
  ctx.stroke();
  ctx.restore();
}

// ── 圓形雙圈印章 ──
function starPath(ctx, cx, cy, R) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? R * 0.42 : R;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath(); ctx.fill();
}
function arcText(ctx, text, r, pos, maxSize) {
  let size = maxSize;
  ctx.font = `${size}px DocSerifBold, CJK`;
  const maxArc = Math.PI * 1.32 * r;
  while (ctx.measureText(text).width > maxArc && size > 9) { size -= 1; ctx.font = `${size}px DocSerifBold, CJK`; }
  const chars = [...String(text)];
  const ws = chars.map((c) => ctx.measureText(c).width);
  const span = ws.reduce((a, b) => a + b, 0) / r;
  let cum = 0;
  chars.forEach((c, i) => {
    const mid = (cum + ws[i] / 2) / r; cum += ws[i];
    const a = pos === 'top' ? -Math.PI / 2 - span / 2 + mid : Math.PI / 2 + span / 2 - mid;
    ctx.save();
    ctx.translate(r * Math.cos(a), r * Math.sin(a));
    ctx.rotate(pos === 'top' ? a + Math.PI / 2 : a - Math.PI / 2);
    ctx.fillText(c, -ws[i] / 2, size * 0.35);
    ctx.restore();
  });
}
function drawStamp(ctx, cx, cy, R, ringTop, ringBottom) {
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(-4 * Math.PI / 180);
  ctx.globalAlpha = 0.65; ctx.strokeStyle = PURPLE; ctx.fillStyle = PURPLE;
  ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 2.6; ctx.beginPath(); ctx.arc(0, 0, R - 15, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(0, 0, R - 62, 0, Math.PI * 2); ctx.stroke();
  arcText(ctx, ringTop, R - 40, 'top', 26);
  arcText(ctx, ringBottom, R - 40, 'bottom', 24);
  starPath(ctx, 0, 0, R * 0.24);
  ctx.restore();
}
function stampRingText(org) {
  const s = String(org || 'СОЮЗ СОВЕТСКИХ СОЦИАЛИСТИЧЕСКИХ РЕСПУБЛИК').toUpperCase();
  return s.length > 70 ? s.slice(0, 70) : s;
}

// ── 國徽 ──
let EMBLEM = null;
async function loadEmblem() {
  if (EMBLEM) return EMBLEM;
  EMBLEM = await loadImage(path.join(__dirname, 'public', 'img', 'emblem.svg'));
  return EMBLEM;
}

// ── 密級標記(第 1 頁右上角,兩行堆疊)──
function secretMark(doc, level, copy) {
  if (!level && !copy) return;
  const lines = [];
  if (level) lines.push(level.toUpperCase());
  if (copy) lines.push(`ЭКЗ. № ${copy}`);
  lines.slice(0, 2).forEach((l, i) => {
    const n = cells(l);
    typeAt(doc.pages[0].ctx, l, Math.max(0, CELLS - n), TOP - 96 + i * LINE, 0.92, doc.rnd);
  });
}

// ── 日期 ──
function ruDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return null;
  const d = Number(m[3]), mo = Number(m[2]), y = Number(m[1]);
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 1900 || y > 2100) return null;
  return { d, mo, y, text: `${d} ${MONTHS[mo - 1]} ${y} г.` };
}

// ── 正規化 / 驗證 ──
class InputError extends Error {}
const ctl = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

function normalize(type, f = {}) {
  const T = TYPES[type];
  if (!T) throw new InputError('未知的文種');
  for (const [k, max] of Object.entries(LIMITS)) {
    const v = f[k];
    if (v != null && String(v).length > max) throw new InputError(`欄位「${k}」超過長度上限 ${max} 字元`);
  }
  const pick = (k, max, dflt) => { const v = ctl(f[k]).slice(0, max); return v || dflt; };
  const date = ruDate(f.date) || ruDate(new Date().toISOString().slice(0, 10));
  if (!date) throw new InputError('日期格式不正確(需為 YYYY-MM-DD)');
  const paper = PAPERS[f.paper] ? f.paper : 'standard';
  const secret = SECRET_LEVELS.includes(f.secret) ? f.secret : '';
  const copyRaw = ctl(f.copy).replace(/[^\d]/g, '').slice(0, 4);
  const number = ctl(f.number).replace(/[<>]/g, '').slice(0, 24) || '1';
  let title = ctl(f.title).slice(0, 160).replace(/\s+/g, ' ');
  title = title.replace(/[.;:,]+$/, '');            // 標題末不加句點
  if (title && !/^(О|Об)\s/i.test(title)) title = 'О ' + title;
  return {
    type, date, number, paper, secret, copy: copyRaw,
    org: pick('org', 160, T.defOrg),
    place: pick('place', 64, T.defPlace),
    title,
    preamble: ctl(f.preamble).slice(0, 900),
    body: ctl(f.body).slice(0, 6000),
    position: pick('position', 160, T.defPos),
    name: pick('name', 64, T.defName),
    position2: T.signers > 1 ? ctl(f.position2).slice(0, 160) : '',
    name2: T.signers > 1 ? ctl(f.name2).slice(0, 64) : '',
  };
}

// ── 各文種版面 ──
function buildPrikaz(d, doc) {
  doc.emblemBlock(20);
  doc.orgBlock(d.org);
  doc.kindBlock('ПРИКАЗ', { size: 74, spacingEm: 0.16 });
  doc.dateRow(d.date.text, d.number);
  doc.centerLine(d.place);
  doc.y += 10;
  doc.titleBlock(d.title);
  if (d.preamble) { doc.para(d.preamble, { indent: 5 }); doc.y += 6; }
  doc.need(BODY * 3);
  doc.line('ПРИКАЗЫВАЮ:', { alpha: 0.95 });
  doc.y += 6;
  doc.clauses(d.body);
  doc.y += BODY * 0.6;
  doc.signBlock([{ position: d.position, name: d.name }]);
}

function buildPostanovlenie(d, doc) {
  doc.orgBlock(d.org, { size: 48 });
  doc.kindBlock('ПОСТАНОВЛЕНИЕ', { size: 68, spacingEm: 0.1 });
  doc.dateRow('от ' + d.date.text, d.number);
  doc.centerLine(d.place);
  doc.y += 10;
  doc.titleBlock(d.title);
  const lead = `${d.org} постановляет:`;
  doc.need(BODY * 3);
  for (const ln of wrapCells(lead, CELLS)) doc.line(ln, { alpha: 0.95 });
  doc.y += 6;
  doc.clauses(d.body);
  doc.y += BODY * 0.6;
  doc.signBlock([
    { position: d.position, name: d.name },
    { position: d.position2, name: d.name2 },
  ]);
}

function buildUkaz(d, doc) {
  doc.emblemBlock(20);
  doc.orgBlock(d.org, { size: 48 });
  doc.kindBlock('УКАЗ', { size: 108, spacingEm: 0.15, gap: 26 });
  doc.dateRow('от ' + d.date.text, d.number);
  doc.centerLine(d.place);
  doc.y += 10;
  doc.titleBlock(d.title);
  doc.para(d.body, { indent: 5 });
  doc.y += BODY * 0.6;
  doc.signBlock([
    { position: d.position, name: d.name },
    { position: d.position2, name: d.name2 },
  ]);
}

function buildSpravka(d, doc) {
  // 角式機關名方框(左上)
  const ctx = doc.ctx;
  const lines = wrapCells(d.org.toUpperCase(), 28);
  const bw = 1060, bh = lines.length * 44 + 56;
  ctx.save();
  ctx.strokeStyle = INK; ctx.globalAlpha = 0.7; ctx.lineWidth = 2.4;
  ctx.strokeRect(LEFT + 1.2, TOP + 1.2, bw, bh);
  ctx.globalAlpha = 1; ctx.restore();
  lines.forEach((ln, i) => centerSpaced(ctx, ln, TOP + 40 + i * 44, '30px DocSerifBold, CJK', 1.4, LEFT + bw / 2));
  doc.y = TOP + bh + 70;
  doc.kindBlock('СПРАВКА', { size: 78, spacingEm: 0.14 });
  doc.dateRow(d.date.text, d.number);
  doc.centerLine(d.place);
  doc.y += 10;
  doc.titleBlock(d.title);
  doc.para(d.body, { indent: 5 });
  doc.y += BODY * 0.6;
  doc.signBlock([{ position: d.position, name: d.name }], { mlp: true });
}

const BUILDERS = { prikaz: buildPrikaz, postanovlenie: buildPostanovlenie, ukaz: buildUkaz, spravka: buildSpravka };

// ── 產圖 ──
async function generate(type, raw) {
  await loadEmblem();
  const T = TYPES[type];
  if (!T) throw new InputError('未知的文種');
  const d = normalize(type, raw);
  const seed = parseInt(crypto.createHash('sha256').update(JSON.stringify(d)).digest('hex').slice(0, 8), 16);
  const doc = new Doc(PAPERS[d.paper], seed);
  doc.orgName = d.org;
  BUILDERS[type](d, doc);

  // 頁碼置上邊界中央(不加 стр.)
  for (let i = 1; i < doc.pages.length; i++) {
    const { ctx } = doc.pages[i];
    const s = String(i + 1);
    const startCell = Math.round((CELLS - cells(s)) / 2);
    typeAt(ctx, s, startCell, TOP - 16, 0.85, doc.rnd);
  }
  secretMark(doc, d.secret, d.copy);

  const slug = `${type}-${d.date.y}-${String(d.number).replace(/[^0-9A-Za-z]/g, '') || '1'}`;
  return {
    meta: { type, title: d.title, date: d.date.text, number: d.number, pages: doc.pages.length, sign: doc.signBaselines || [] },
    pages: doc.pages.map((p, i) => ({ name: `${slug}-p${i + 1}`, buf: p.c.toBuffer('image/png', { compressionLevel: 9 }) })),
  };
}

module.exports = {
  generate, normalize, InputError, TYPES, LIMITS, SECRET_LEVELS, PAPERS, PAPER_ZH,
  GEOM: { MM, W, H, LEFT, RIGHT, TOP, BOTTOM, TW, LINE, BODY, CELLS, MONO, CJKSZ, CX, FIRST },
};
