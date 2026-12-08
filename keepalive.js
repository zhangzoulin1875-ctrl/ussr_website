// 保活:Render 免費服務 15 分鐘沒有「進來的流量」就會休眠,Bot 也跟著斷線。
// 這裡每 10 分鐘由服務自己對自己的公開網址發一次 GET /healthz(請求會繞出 Render 再從外部進來,算外部流量)。
// 限制:只在服務活著時有用;若服務已休眠/重啟,需要外部監控(如 UptimeRobot)從外面叫醒它。
const INTERVAL_MS = 10 * 60 * 1000;      // 低於 15 分鐘門檻,留 5 分鐘餘裕
const TIMEOUT_MS = 20 * 1000;
const state = { enabled: false, url: null, lastOk: null, lastFail: null, ok: 0, fail: 0, consecutiveFail: 0 };

async function ping() {
  const t = Date.now();
  try {
    const r = await fetch(state.url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'cccp-keepalive', 'Cache-Control': 'no-cache' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.ok++; state.consecutiveFail = 0; state.lastOk = Date.now();
    return { ok: true, ms: Date.now() - t };
  } catch (e) {
    state.fail++; state.consecutiveFail++; state.lastFail = Date.now();
    // 連續失敗才記錄,避免每次網路抖動都洗版;不重試轟炸,等下一輪
    if (state.consecutiveFail === 1 || state.consecutiveFail % 6 === 0) console.warn(`[Keepalive] ping 失敗(連續 ${state.consecutiveFail} 次):${e.message}`);
    return { ok: false, err: e.message };
  }
}

function start() {
  // 只在 Render 上啟動;Render 會自動提供 RENDER_EXTERNAL_URL。本機沒有就不啟動,避免開發時亂打。
  const base = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base || process.env.KEEPALIVE === '0') { console.log('[Keepalive] 未啟動(無 RENDER_EXTERNAL_URL 或 KEEPALIVE=0)'); return state; }
  state.url = base.replace(/\/+$/, '') + '/healthz';
  state.enabled = true;
  const timer = setInterval(ping, INTERVAL_MS);
  timer.unref();                           // 不阻止程式正常結束
  console.log(`[Keepalive] 已啟動:每 ${INTERVAL_MS / 60000} 分鐘 ping ${state.url}`);
  return state;
}
module.exports = { start, ping, state, INTERVAL_MS };
