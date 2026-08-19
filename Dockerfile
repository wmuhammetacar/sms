# ─── Build stage: React frontend ───────────────────────────────
FROM node:18-alpine AS client-build
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# ─── Runtime stage ────────────────────────────────────────────
FROM node:18-alpine
WORKDIR /app

ENV NODE_ENV=production
# Kalıcı volume'da veri/backup saklanır (better-sqlite3 native derleme dahil)
ENV DB_PATH=/app/data/sms_panel.db

# Kök bağımlılıklar (better-sqlite3 native derleme için build araçları yükle)
COPY package.json package-lock.json ./
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
    && npm ci --omit=dev \
    && apk del .build-deps

COPY server/src ./server/src
COPY server/scripts ./server/scripts
COPY server/.env.example ./server/.env.example
COPY --from=client-build /app/client/build ./client/build

# Veri dizinleri (kalıcı volume ile bağlanır)
RUN mkdir -p /app/data /app/backups /app/server/uploads

EXPOSE 5001

CMD ["node", "server/src/index.js"]