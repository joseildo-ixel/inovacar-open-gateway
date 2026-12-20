# Imagem base fixada por versão e digest (reprodutível; atualize via Dependabot/renovate)
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY nest-cli.json tsconfig*.json ./
COPY src ./src
COPY public ./public
COPY data ./data
COPY database/migrations ./database/migrations
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS production

WORKDIR /app
ENV NODE_ENV=production

# Corrige CVEs do Alpine (busybox/ssl_client) e remove npm/npx da imagem final: não são usados
# em runtime e carregavam o `tar` vulnerável (trivy: 22 HIGH).
RUN apk upgrade --no-cache  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/data ./data
COPY --from=builder /app/public ./public
COPY --from=builder /app/database/migrations ./database/migrations

EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3   CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/api/v1/health/live" || exit 1
CMD ["node", "dist/main.js"]
