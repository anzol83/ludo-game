# syntax=docker/dockerfile:1
# Game server image (Railway, Fly.io, any container host). Render users can use render.yaml instead.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace @ludo/server --workspace @ludo/shared --include-workspace-root
COPY tsconfig.base.json ./
COPY shared shared
COPY server server
RUN npm run build -w @ludo/server && npm prune --omit=dev --workspace @ludo/server --workspace @ludo/shared

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/package.json server/
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://localhost:'+(process.env.PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
