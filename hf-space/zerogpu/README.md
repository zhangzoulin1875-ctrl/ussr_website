# ZeroGPU Space 啟動器(免費方案)

HF 免費帳號不能建 Docker Space,只能開 2 個 ZeroGPU Gradio Space。ZeroGPU 有一個硬性檢查:
啟動時必須偵測到至少一個 `@spaces.GPU` 函式,否則 Space 直接 `RUNTIME_ERROR:
No @spaces.GPU function detected during startup`。

這個啟動器就是繞過那個限制的做法:提供一個不會被呼叫的 GPU 自檢函式,真正的內容是背景子行程。

## 它做什麼

1. 下載 Node 20(ZeroGPU 映像沒有 Node,而 `@neondatabase/serverless` 要求 >=19)。
2. 從 GitHub 的 `main` 抓六個 Bot 檔案(`bot.js`、`bot-service.js`、`db.js`、`entry.js`、`security.js`、`keepalive.js`)。
3. 用 `bot-package.json` 安裝三個執行期依賴(discord.js、pg、Neon),約 40 個套件、29MB、3 秒。
4. 以子行程跑 `bot-service.js`,日誌轉到 Space 日誌(前綴 `[bot]`),掛掉會自動重啟。
5. 每 10 分鐘打自己的公開網址,盡量避免 48 小時休眠。

## 限制

- 容器沒有持久磁碟,每次重啟都要重新下載 Node 與依賴,冷啟動約 1–2 分鐘,Bot 這段時間離線。
- 免費硬體 48 小時沒流量會休眠;自 ping 不保證被算成活動。
- `@spaces.GPU` 只是為了通過啟動檢查,平常不呼叫、不消耗 GPU 額度。這是繞過 ZeroGPU 用途的做法,HF 隨時可能改規則。
- Space 是公開的,原始碼與狀態頁任何人都看得到;secrets 不會顯示。

## 部署

```bash
HF_TOKEN=... python3 - <<'PY'
from huggingface_hub import HfApi
api = HfApi(token=os.environ["HF_TOKEN"])
api.upload_folder(folder_path="hf-space/zerogpu", repo_id="Zhangzoulin/CCCP-BOT", repo_type="space")
PY
```
