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
| `DATA_DIR` | 綁定資料存放目錄(Render 請掛載 Disk,否則重啟會清空) |

Discord Developer Portal > OAuth2 > Redirects 需加入 `BASE_URL/auth/discord/callback`。

## 功能
- `/auth/discord` Discord OAuth2 登入與綁定
- `/account` 我的帳號(登出、解除綁定)
- `/admin` 管理後台(僅管理員)

## 管理後台
- 入口 `/admin`,密碼為環境變數 `SESSION_SECRET`(與 Discord 登入無關)。
- 可編輯 `data/*.json` 全部內容;修改存於 `DATA_DIR/content`,舊版自動備份到 `content-backups`。
- Render 免費方案無持久磁碟,重啟後修改會消失;請掛 Disk 到 `/var/data` 並設 `DATA_DIR=/var/data`。
- 舊的 Discord 綁定名單移到 `/admin/discord`。
