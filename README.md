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

## 護照自動辦理(/passport)
- 用戶上傳大頭貼並填寫資料,伺服器即時產出 5 張 PNG:封面、資料頁、戶籍頁、婚姻兵役頁、備註頁,可逐張下載或打包 ZIP。
- 版式參考蘇聯 1974 年式國內護照(深酒紅封面、米色內頁)。國徽為維基共享資源公有領域檔案(Coat of arms of the Soviet Union 1956–1991)。
- 使用 `@napi-rs/canvas` 產圖,字體 Noto Serif/Sans TC(SIL OFL 授權)放在 `fonts/`。
- 不保存照片與成品:成品只放記憶體 10 分鐘供下載。限制:照片 5 MB 內、僅 JPG/PNG/WebP(以檔頭驗證)、每 IP 每分鐘 6 次。
- 護照編號與簽發日期由系統產生。內容為角色扮演用虛構證件。

## 管理後台權限(/admin)
- 以 Discord 登入,且必須在聯盟伺服器擁有「管理員」權限(伺服器擁有者,或任一身分組含 ADMINISTRATOR)才能進入。
- 權限由 Bot 即時向 Discord 查詢(60 秒快取),被撤權後約 1 分鐘內失效;查詢失敗一律拒絕。
- 不再使用 `ADMIN_DISCORD_IDS`。
- 備援:環境變數 `ADMIN_PASSWORD_LOGIN=1` 才開放以 `SESSION_SECRET` 密碼登入(預設關閉)。
- 部署區域:Render 免費方案 Oregon 的共用出口 IP 被 Discord 封鎖,已改部署到 Singapore(cccp-website)。
