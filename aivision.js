// AI 看圖:從訊息(含被回覆的那則)抽出圖片 → 下載成 base64 → 依模型能力挑能看圖的模型。
// 安全:只抓 Discord 自家 CDN、限大小與張數、逾時、不跟隨轉址;下載失敗就當沒有圖,不影響文字回覆。
const MAX_IMAGES = 3, MAX_BYTES = 6 * 1024 * 1024, FETCH_MS = 8000;
const OK_MIME = /^image\/(png|jpe?g|webp|gif)$/i;
const CDN = /^(cdn\.discordapp\.com|media\.discordapp\.net|images-ext-\d+\.discordapp\.net)$/;
const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

// 已實測能看圖的模型(2026-12-10 用同一張紅底黃星「CCCP 1922」測試,顏色、圖形、文字皆答對)。
// Gemini 的 gemini-3.1-flash-lite 官方為多模態,但當天持續 503 無法實測,列為「未實測」:先試,若回 400 就自動學習排除。
const VISION_VERIFIED = [
  'nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',   // 0.6 秒
  'nvidia:nvidia/nemotron-3.5-bolt-e4b',                    // 0.9 秒
  'nvidia:thinkingmachines/inkling-2-mini',                 // 1.2 秒
  'nvidia:nvidia/ising-calibration-1.5-31b',                // 3.2 秒
  'nvidia:minimaxai/minimax-m3.1-flash',                    // 7.7 秒
  'nvidia:mistralai/mistral-large-4-1t-a52b',               // 13 秒
  'nvidia:stepfun-ai/step-5-preview',
  'nvidia:thinkingmachines/inkling-2-small',
  'nvidia:z-ai/glm-5.3-flash',                              // 46 秒,最後手段
  'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b',          // 44 秒
];
const VISION_UNVERIFIED = [/^gemini-(3|2\.5|2)[\w.-]*(flash|pro)/];   // 官方多模態,但沒實測
// 明確不支援(實測 400 "multimodal processing is not supported")
const NO_VISION = /nemotron-3-ultra|nemotron-3\.5-lightning|laguna|riva-translate|embed|rerank|safety|guard|starcoder|gliner|pplx-decider/i;
const learnedNo = new Set();            // 執行中學到「這個模型不吃圖」(400 + multimodal/image)
const isVerified = (m) => VISION_VERIFIED.includes(m);
function canSee(m) {
  if (learnedNo.has(m) || NO_VISION.test(m)) return false;
  return isVerified(m) || VISION_UNVERIFIED.some((re) => re.test(m));
}
const learnNoVision = (m) => { learnedNo.add(m); };
// 有圖時的模型順序:使用者清單中能看圖的(原順序)→ 內建已驗證的視覺備援(依速度)。
// 回傳 { models, added }:added 為「清單裡沒有、臨時補上的」。
function pickModels(userList, hasImage) {
  if (!hasImage) return { models: userList, added: [] };
  const mine = userList.filter(canSee);
  const extra = VISION_VERIFIED.filter((m) => !mine.includes(m) && !learnedNo.has(m));
  return { models: [...mine, ...extra].slice(0, 6), added: extra.slice(0, Math.max(0, 6 - mine.length)) };
}

function mimeOf(att) {
  const ct = String(att.contentType || att.content_type || '').split(';')[0].trim().toLowerCase();
  if (OK_MIME.test(ct)) return ct;
  const m = String(att.name || att.url || '').toLowerCase().match(/\.(png|jpe?g|webp|gif)(\?|$)/);
  return m ? EXT_MIME[m[1]] : null;
}
// 從單一訊息收集候選圖片(附件 + 嵌入圖);不下載
function collect(msg) {
  const out = [];
  const push = (url, mime, size, name) => { if (url && out.length < 12) out.push({ url, mime, size: size || 0, name: name || '' }); };
  try {
    for (const a of (msg.attachments ? [...msg.attachments.values()] : [])) { const mime = mimeOf(a); if (mime) push(a.proxyURL || a.url, mime, a.size, a.name); }
    for (const e of (msg.embeds || [])) {
      const img = (e.image && (e.image.proxyURL || e.image.proxy_url || e.image.url)) || (e.thumbnail && e.type === 'image' && (e.thumbnail.proxyURL || e.thumbnail.url));
      if (img) { const mime = mimeOf({ url: img }) || 'image/png'; push(img, mime, 0, 'embed'); }
    }
    // 貼圖(PNG/APNG 才能當圖;Lottie 不行)
    for (const st of (msg.stickers ? [...msg.stickers.values()] : [])) if (st.format === 1 || st.format === 2) push(st.url, 'image/png', 0, 'sticker:' + st.name);
  } catch {}
  return out;
}
async function download(c) {
  let u; try { u = new URL(c.url); } catch { return null; }
  if (u.protocol !== 'https:' || !CDN.test(u.hostname)) return null;          // SSRF:只收 Discord 自家 CDN
  if (c.size && c.size > MAX_BYTES) return { skipped: '圖片太大(上限 6MB)', name: c.name };
  try {
    const r = await fetch(c.url, { signal: AbortSignal.timeout(FETCH_MS), redirect: 'error' });
    if (!r.ok) return null;
    const len = Number(r.headers.get('content-length') || 0); if (len > MAX_BYTES) return { skipped: '圖片太大(上限 6MB)', name: c.name };
    const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > MAX_BYTES) return { skipped: '圖片太大(上限 6MB)', name: c.name };
    // 不信任標頭:看檔案開頭的魔術位元組,真的是圖才收(避免別人把非圖檔偽裝成 .png)
    const mime = sniff(buf); if (!mime) return null;
    return { mime, b64: buf.toString('base64'), bytes: buf.length, name: c.name };
  } catch { return null; }
}
function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.slice(0, 3).toString() === 'GIF') return 'image/gif';
  return null;
}
// 取出這則訊息「要看的圖」:自己的圖優先,其次被回覆那則的圖。回傳 { images, notes }
async function gather(message) {
  const cands = collect(message); let source = 'self';
  let ref = null;
  if (message.reference && message.reference.messageId) {
    try { ref = await Promise.race([message.fetchReference(), new Promise((r) => setTimeout(() => r(null), 4000))]); } catch { ref = null; }
    if (ref) for (const c of collect(ref)) cands.push({ ...c, fromReply: true });
  }
  const images = [], notes = [];
  for (const c of cands.slice(0, MAX_IMAGES + 2)) {
    if (images.length >= MAX_IMAGES) break;
    const d = await download(c);
    if (!d) continue;
    if (d.skipped) { notes.push(d.skipped); continue; }
    images.push({ ...d, fromReply: !!c.fromReply });
  }
  return { images, notes, replyAuthor: ref && ref.author ? ref.author : null };
}
const hint = (images) => images.length ? `\n\n[附圖 ${images.length} 張${images.some((i) => i.fromReply) ? '(含對方回覆的那則訊息裡的圖)' : ''}。請實際觀察圖片內容後回答,不要憑檔名或猜測;看不清楚就如實說看不清楚。]` : '';
module.exports = { gather, collect, pickModels, canSee, isVerified, learnNoVision, hint, sniff, MAX_IMAGES, VISION_VERIFIED, _learned: learnedNo };
