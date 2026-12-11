FROM node:24-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY nest-cli.json tsconfig*.json ./
COPY src ./src
COPY public ./public
COPY data ./data
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-alpine AS production

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/data ./data
COPY --from=build /app/public ./public

EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]
