// Bot 專用入口:給 Hugging Face Spaces 或任何容器主機用,只跑 Discord Bot,不跑官網。
// 啟動順序:先開 HTTP 健康端口(HF 會檢查 7860)→ 連資料庫 → 啟動 Bot。
// 資料仍在同一個 Neon:入境申請、AI 設定、綁定名單不會因為換主機而不見。
const http = require('http');

const PORT = Number(process.env.PORT) || 7860;
let botStarted = false;
let dbMode = 'file';

const server = http.createServer((req, res) => {
  const path = String(req.url || '/').split('?')[0];
  if (path === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    return res.end('ok');
  }
  if (path === '/status' || path === '/healthz/keepalive') {
    let bot = null;
    if (botStarted) { try { bot = require('./bot').botHealth(); } catch {} }
    const k = require('./keepalive').state;
    const ago = (t) => (t ? Math.round((Date.now() - t) / 60000) : null);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({
      service: 'cccp-bot',
      db: dbMode,
      bot_enabled: process.env.BOT_ENABLED !== '0',
      uptime_minutes: Math.round(process.uptime() / 60),
      bot,
      rp: (() => { try { return require('./rpbot').rpHealth(); } catch { return null; } })(),
      keepalive: { enabled: k.enabled, ok: k.ok, fail: k.fail, last_ok_minutes_ago: ago(k.lastOk) },
    }));
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>CCCP official · Bot</title>'
    + '<body style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:60px auto;padding:0 16px;line-height:1.7">'
    + '<h1>☭ CCCP official</h1><p>Discord Bot 服務正在運行。</p><p><a href="/status">服務狀態</a></p></body></html>');
});

server.listen(PORT, () => console.log(`[service] HTTP 健康端口 ${PORT} 已開啟`));

(async () => {
  const db = require('./db');
  try { await db.init(); dbMode = db.mode; }
  catch (e) { console.error('[db] 初始化失敗,以檔案模式啟動:', String(e.message).replace(/:[^@:\s]*@/, ':***@')); }
  const { startBot, shared } = require('./bot');
  startBot();
  botStarted = true;
  try { require('./rpbot').start(shared); } catch (e) { console.error('[RP] 副 Bot 載入失敗(不影響主 Bot):', e.message); }
  require('./keepalive').start();
})();

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  try { await require('./db').flush(); } catch {}
  process.exit(0);
});
