# Hugging Face Space(Docker SDK):只跑 Discord Bot,不跑官網。
# 建置時從 GitHub 拉最新程式,不在這裡複製一份會過期的程式碼。
# 更新流程:在 GitHub 推新 commit → 到 Space 設定按 Factory rebuild(或改 BUILD_REV 變數)。
FROM node:20-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ARG REPO_URL=https://github.com/zhangzoulin1875-ctrl/ussr_website.git
ARG REPO_REF=main
# 改這個值可強制重新 clone;平常可直接用 Space 的 Factory rebuild
ARG BUILD_REV=1

RUN git clone --depth 1 --branch "${REPO_REF}" "${REPO_URL}" . \
 && npm ci --omit=dev --no-audit --no-fund \
 && rm -rf .git \
 && chown -R node:node /app

# HF 只放行 80/443/8080,DATABASE_URL 一律走 Neon 的 HTTPS 驅動(5432 會失敗)
ENV NODE_ENV=production \
    PORT=7860 \
    BOT_ENABLED=1 \
    DB_FORCE_HTTP=1

USER node
EXPOSE 7860

CMD ["node", "bot-service.js"]
