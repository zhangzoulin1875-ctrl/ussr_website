---
title: CCCP Official Bot
emoji: ☭
colorFrom: red
colorTo: yellow
sdk: docker
app_port: 7860
pinned: false
short_description: 蘇聯模擬國家 Discord Bot
---

# CCCP official · Discord Bot

蘇維埃社會主義共和國聯盟(Discord 模擬國家)的機器人服務。容器裡只跑 `bot-service.js`:
Discord gateway、斜線指令 `/ai` `/security` `/entry`,以及一個給 Hugging Face 健康檢查用的 HTTP 端口(7860)。

官網仍在 Render;兩邊共用同一個 Neon 資料庫,入境申請、AI 設定、綁定名單都沿用,不需要搬資料。

## 這個 Space 需要的 Secrets

到 **Settings → Variables and secrets** 設定。Secret 不會出現在日誌或檔案裡。

| 名稱 | 類型 | 說明 |
|---|---|---|
| `DISCORD_BOT_TOKEN` | Secret | Bot token(必填) |
| `DATABASE_URL` | Secret | Neon 的 **Pooled** 連線字串(必填) |
| `DISCORD_CLIENT_ID` | Variable | 應用程式 ID,預設已寫在程式裡 |
| `DISCORD_GUILD_ID` | Variable | 聯盟伺服器 ID,預設已寫在程式裡 |
| `KEEPALIVE_URL` | Variable | 這個 Space 的公開網址,例如 `https://xxx-cccp-bot.hf.space`,用來每 10 分鐘自 ping 防休眠 |
| `AI_ENABLED` | Variable | `0` 暫停 AI(預設)、`1` 啟用 |
| `GEMINI_RELAY_KEY` | Secret | 只有啟用 AI 時才需要 |

> 不要建立名為 `SPACE_ID`、`SPACE_HOST`、`CPU_CORES` 之類的變數,HF 平台自己會用,覆蓋會讓 Space 起不來。

## 部署順序(很重要)

同一個 bot token 只能有一個 gateway session,兩台主機同時跑會互踢。切換時照這個順序:

1. 先把 `BOT_ENABLED=0` 加進 **Render** 的環境變數(官網仍需要 bot token 查管理員權限,所以 token 不能拿掉)。
2. 確認 Render 重新部署後,`/healthz/keepalive` 顯示 Bot 未啟動。
3. 再啟動這個 Space。日誌出現 `[Bot] 已登入為 CCCP official#...` 即成功。
4. 到 Discord 測試 `/entry status`、`/security scan`。

## 更新程式

Space 不會自動追 GitHub。推了新 commit 之後,到 Space 右上角 **Settings → Factory rebuild**(或改 `BUILD_REV` 變數觸發重建)。

## 已知限制

- 免費硬體 48 小時沒有流量會休眠,Bot 會離線。`KEEPALIVE_URL` 自 ping 可以延後,但 HF 是否把它算成「使用」沒有保證;要真正 24/7 需要付費硬體並把 sleep 設成 Never。
- HF 只放行 80/443/8080;資料庫因此強制走 Neon HTTPS 驅動(`DB_FORCE_HTTP=1` 已寫在 Dockerfile)。
- 容器磁碟不持久化,所以狀態一律存 Neon;不要把 `entry_config.json` 之類的東西改回本機檔案。
