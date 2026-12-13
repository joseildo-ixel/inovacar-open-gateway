FROM node:24-alpine AS builder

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

FROM node:24-alpine AS production

WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/data ./data
COPY --from=builder /app/public ./public
COPY --from=builder /app/database/migrations ./database/migrations

EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]
