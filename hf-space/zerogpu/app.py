# CCCP official Bot · Hugging Face ZeroGPU Space 上的啟動器
# ZeroGPU 只提供 Python/Gradio 環境,所以這裡負責:
#   1. 下載 Node 20(ZeroGPU 映像沒有 Node,而 Neon 驅動要求 >=19)
#   2. 從 GitHub 抓 Bot 程式,安裝三個執行期依賴
#   3. 以子行程跑 bot-service.js,並把日誌轉到 Space 日誌
#   4. 提供 Gradio 狀態頁,以及 ZeroGPU 必需的 @spaces.GPU 函式
import json
import os
import shutil
import subprocess
import threading
import time
import urllib.request

os.environ.setdefault("GRADIO_SSR_MODE", "false")

import gradio as gr
import spaces

REPO_RAW = "https://raw.githubusercontent.com/zhangzoulin1875-ctrl/ussr_website/main/"
BOT_FILES = ["bot.js", "bot-service.js", "db.js", "entry.js", "security.js", "keepalive.js"]
NODE_VERSION = "20.18.0"
ROOT = "/tmp/ussr-bot"
APP_DIR = os.path.join(ROOT, "app")
NODE_DIR = os.path.join(ROOT, "node")
BOT_PORT = 7861
HERE = os.path.dirname(os.path.abspath(__file__))

STATE = {
    "phase": "starting",
    "detail": "",
    "node": None,
    "bot_pid": None,
    "restarts": 0,
    "bot": None,
    "updated": None,
}
CHILD = None
STOP = False


def log(msg):
    print(f"[supervisor] {msg}", flush=True)


def set_state(**kw):
    STATE.update(kw)
    STATE["updated"] = time.strftime("%Y-%m-%d %H:%M:%S")


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "cccp-bot-supervisor"})
    with urllib.request.urlopen(req, timeout=180) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)


def ensure_node():
    node_bin = os.path.join(NODE_DIR, "bin", "node")
    if os.path.exists(node_bin):
        return node_bin
    os.makedirs(ROOT, exist_ok=True)
    tar = os.path.join(ROOT, "node.tar.gz")
    set_state(phase="node", detail=f"download Node {NODE_VERSION}")
    log(f"download Node {NODE_VERSION}")
    download(f"https://nodejs.org/dist/v{NODE_VERSION}/node-v{NODE_VERSION}-linux-x64.tar.gz", tar)
    subprocess.run(["tar", "-xzf", tar, "-C", ROOT], check=True)
    os.rename(os.path.join(ROOT, f"node-v{NODE_VERSION}-linux-x64"), NODE_DIR)
    os.remove(tar)
    return node_bin


def prepare_app():
    os.makedirs(APP_DIR, exist_ok=True)
    set_state(phase="code", detail="download bot source")
    for name in BOT_FILES:
        download(REPO_RAW + name, os.path.join(APP_DIR, name))
    shutil.copy(os.path.join(HERE, "bot-package.json"), os.path.join(APP_DIR, "package.json"))
    set_state(phase="deps", detail="npm install")
    env = dict(os.environ)
    env["PATH"] = os.path.join(NODE_DIR, "bin") + ":" + env.get("PATH", "")
    subprocess.run(
        [os.path.join(NODE_DIR, "bin", "npm"), "install", "--omit=dev", "--no-audit", "--no-fund"],
        cwd=APP_DIR,
        env=env,
        check=True,
    )


PASS_ENV = [
    "DISCORD_BOT_TOKEN",
    "DATABASE_URL",
    "DISCORD_CLIENT_ID",
    "DISCORD_GUILD_ID",
    "GEMINI_RELAY_KEY",
    "GEMINI_RELAY_URL",
    "AI_ENABLED",
]


def spawn_bot(node_bin):
    env = {k: os.environ[k] for k in PASS_ENV if os.environ.get(k)}
    env.update(
        PORT=str(BOT_PORT),
        BOT_ENABLED=os.environ.get("BOT_ENABLED", "1"),
        DB_FORCE_HTTP="1",
        NODE_ENV="production",
    )
    p = subprocess.Popen(
        [node_bin, "bot-service.js"],
        cwd=APP_DIR,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    set_state(bot_pid=p.pid, phase="running", detail="bot process started")
    log(f"bot pid={p.pid} BOT_ENABLED={env['BOT_ENABLED']} db={'set' if env.get('DATABASE_URL') else 'missing'}")

    def relay():
        for line in p.stdout:
            print("[bot] " + line.rstrip(), flush=True)

    threading.Thread(target=relay, daemon=True).start()
    return p


def poll_bot():
    while True:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{BOT_PORT}/status", timeout=3) as r:
                STATE["bot"] = json.loads(r.read().decode())
        except Exception as e:
            STATE["bot"] = {"reachable": False, "error": f"{type(e).__name__}: {e}"}
        time.sleep(15)


def supervise():
    global CHILD
    while True:
        try:
            node_bin = ensure_node()
            prepare_app()
            break
        except Exception as e:
            set_state(phase="error", detail=f"{type(e).__name__}: {e}")
            log(f"setup failed: {type(e).__name__}: {e}")
            time.sleep(30)

    while not STOP:
        CHILD = spawn_bot(node_bin)
        rc = CHILD.wait()
        if STOP:
            break
        STATE["restarts"] += 1
        log(f"bot exited rc={rc}, restart in 5s")
        time.sleep(5)


SPACE_URL = os.environ.get("SPACE_PUBLIC_URL") or (
    f"https://{os.environ['SPACE_HOST']}" if os.environ.get("SPACE_HOST") else None
)


def keepalive():
    """HF 免費硬體 48 小時沒流量會休眠;定期打自己的公開網址,讓 Space 保持清醒。"""
    if not SPACE_URL:
        return
    while True:
        time.sleep(600)
        try:
            req = urllib.request.Request(SPACE_URL + "/", headers={"User-Agent": "cccp-keepalive"})
            with urllib.request.urlopen(req, timeout=20) as r:
                log(f"keepalive {r.status} {SPACE_URL}")
        except Exception as e:
            log(f"keepalive fail {type(e).__name__}: {e}")


threading.Thread(target=supervise, daemon=True).start()
threading.Thread(target=poll_bot, daemon=True).start()
threading.Thread(target=keepalive, daemon=True).start()


def status():
    return json.dumps(STATE, ensure_ascii=False, indent=2)


@spaces.GPU
def gpu_selfcheck():
    return "gpu ok"


with gr.Blocks(title="CCCP Bot") as demo:
    gr.Markdown(
        "# ☭ CCCP official · Bot\n"
        "Discord Bot 執行在 ZeroGPU Space 上。下面是啟動器與 Bot 的即時狀態。"
    )
    out = gr.Textbox(label="status", lines=20, value="starting...")
    with gr.Row():
        gr.Button("重新整理").click(status, outputs=out)
        gpu_out = gr.Textbox(label="GPU 自檢")
        gr.Button("GPU 自檢").click(gpu_selfcheck, outputs=gpu_out)
    demo.load(status, outputs=out)

kw = {"server_name": "0.0.0.0", "server_port": 7860}
if "ssr_mode" in __import__("inspect").signature(demo.launch).parameters:
    kw["ssr_mode"] = False
demo.launch(**kw)
