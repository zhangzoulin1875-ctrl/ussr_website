// Gemini 沒有「剩餘額度」API,所以這裡只做兩件真實的事:
//  1) 本地用量計數:每個模型每天(台北時間)成功/各類失敗次數與 token 用量,存 db,保留 7 天
//  2) 即時狀態:定期對清單內的模型實測一次,記錄「現在可不可用」(額度滿 = 429)
const db = require('./db');
const KEY = 'ai_usage.json';
const KEEP_DAYS = 7;
const day = (t = Date.now()) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);   // 台北日期
const load = () => db.getEdited(KEY) || { days: {}, status: {}, report: {} };
let saveTimer = null;
const save = (d) => { db.saveContent(KEY, d); };       // 內容很小;由 db 層排隊寫入
const bucket = (d, model) => { const k = day(); d.days[k] = d.days[k] || {}; d.days[k][model] = d.days[k][model] || { ok: 0, e429: 0, e503: 0, timeout: 0, other: 0, tokens: 0, last: null }; return d.days[k][model]; };
function prune(d) { const keep = new Set(Array.from({ length: KEEP_DAYS }, (_, i) => day(Date.now() - i * 86400e3))); for (const k of Object.keys(d.days)) if (!keep.has(k)) delete d.days[k]; }

// 記錄一次實際對話呼叫的結果。status:'ok' 或錯誤碼/字串;tokens:usageMetadata.totalTokenCount
function record(model, status, tokens = 0) {
  const d = load(); const b = bucket(d, model);
  if (status === 'ok') { b.ok++; b.tokens += Number(tokens) || 0; }
  else if (status === 429) b.e429++;
  else if (status === 503 || status === 500 || String(status).startsWith('relay5')) b.e503++;
  else if (status === 'network') b.timeout++;
  else b.other++;
  b.last = { at: Date.now(), status: String(status) };
  prune(d); save(d);
}
// 記錄探測結果(即時狀態)
function setStatus(model, r) { const d = load(); d.status[model] = { at: Date.now(), ok: !!r.ok, ms: r.ms || 0, note: r.note || '', live: !!r.live }; save(d); }
const getStatus = (model) => (load().status || {})[model] || null;
const today = (model) => (load().days[day()] || {})[model] || { ok: 0, e429: 0, e503: 0, timeout: 0, other: 0, tokens: 0, last: null };
const week = (model) => { const d = load(); let t = { ok: 0, e429: 0, tokens: 0 }; for (const k of Object.keys(d.days)) { const b = (d.days[k] || {})[model]; if (b) { t.ok += b.ok; t.e429 += b.e429; t.tokens += b.tokens; } } return t; };
const reportState = () => load().report || {};
function setReport(patch) { const d = load(); d.report = { ...(d.report || {}), ...patch }; save(d); }

// 狀態文字
function stateOf(model, cooldownLeftMs) {
  const s = getStatus(model);
  if (cooldownLeftMs > 0) return { icon: '⏸', text: `冷卻中 ${Math.ceil(cooldownLeftMs / 1000)}s` };
  if (!s) return { icon: '⚪', text: '尚未探測' };
  const src = s.live ? '真實對話' : '定時實測';
  if (s.ok) return { icon: '🟢', text: `可用 ${(s.ms / 1000).toFixed(1)}s(${src})` };
  return { icon: (s.note || '').includes('額度') ? '🔴' : '🟠', text: `${s.note || '不可用'}(${src})` };
}
module.exports = { record, setStatus, getStatus, today, week, reportState, setReport, stateOf, day };
