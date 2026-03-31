# ================================================================
# Gantt Chart App - Dockerfile
# ================================================================
FROM node:20-alpine

# 作業ディレクトリ
WORKDIR /app

# 依存関係のインストール（キャッシュ効率化）
COPY package.json ./
RUN npm install --omit=dev

# アプリケーションファイルをコピー
COPY server.js ./
COPY public/   ./public/

# ポート公開
EXPOSE 3000

# ヘルスチェック
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health || exit 1

# 起動
CMD ["node", "server.js"]
