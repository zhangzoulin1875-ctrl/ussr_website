# 蘇維埃社會主義共和國聯盟 官方網站

Discord 模擬國家官網(Node.js + Express)。

## 本機執行
```
npm install
npm start
```

## 環境變數(Render > Environment)
| 名稱 | 說明 |
|---|---|
| `DISCORD_INVITE` | Discord 邀請連結 |
| `DISCORD_CLIENT_SECRET` | OAuth2 Client Secret(必填,登入用) |
| `DISCORD_BOT_TOKEN` | Bot Token(用來判斷是否在伺服器內) |
| `BASE_URL` | 網站完整網址,例如 `https://xxx.onrender.com`(OAuth 回呼用) |
| `SESSION_SECRET` | 任意長隨機字串(必填,簽署登入 cookie) |
| `ADMIN_DISCORD_IDS` | 管理員 Discord ID,逗號分隔(預設為伺服器擁有者) |
| `DATABASE_URL` | Neon 連線字串(建議用 Pooled connection)。未設定時退回檔案儲存,重啟會清空 |

Discord Developer Portal > OAuth2 > Redirects 需加入 `BASE_URL/auth/discord/callback`。

## 功能
- `/auth/discord` Discord OAuth2 登入與綁定
- `/account` 我的帳號(登出、解除綁定)
- `/admin` 管理後台(僅管理員)

## 資料庫(Neon Postgres)
- 啟動時自動建立 `users`、`content`、`content_backups` 三張表,無需手動 migration。
- 綁定用戶與後台編輯的內容都存在資料庫;每次存檔或還原都會把舊版寫入 `content_backups`。
- 連線順序:先用標準 `pg` 直連,失敗(例如只開 443 的環境)自動改用 Neon HTTPS 驅動。
- 資料庫暫時連不上時網站仍會啟動(使用倉庫預設內容),日誌會寫明原因。

## 管理後台
- 入口 `/admin`,密碼為環境變數 `SESSION_SECRET`(與 Discord 登入無關)。
- 可編輯 `data/*.json` 全部內容,存檔即時生效。
- 舊的 Discord 綁定名單在 `/admin/discord`。
