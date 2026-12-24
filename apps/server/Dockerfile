# Build from the repository root: docker build -f apps/server/Dockerfile .
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/desktop/package.json apps/desktop/
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/host-local/package.json packages/host-local/
COPY packages/host-ssh/package.json packages/host-ssh/
# Without scripts: the desktop app's install steps are not for a server.
RUN npm ci -w @drift/server --ignore-scripts --no-audit --no-fund
COPY apps/server apps/server
RUN npm run build -w @drift/server \
  && npm ci -w @drift/server --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim
ENV NODE_ENV=production DATA_DIR=/data
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/apps/server/package.json ./
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/server/drizzle ./drizzle
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3900
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3900)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
