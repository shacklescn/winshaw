# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY scripts/build-web.mjs ./scripts/build-web.mjs
COPY src ./src
RUN pnpm run build:web

# Runtime dependencies only (ssh2 + pure-JS dependencies; excludes Electron and Playwright).
FROM node:22-bookworm-slim AS deps
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl openssh-client python3 tini \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -s /bin/bash -u 10001 winshaw \
  && mkdir -p /data/workspace \
  && chown -R winshaw:winshaw /data /app

COPY --from=deps --chown=winshaw:winshaw /app/node_modules ./node_modules
COPY --from=builder --chown=winshaw:winshaw /app/dist ./dist
COPY --from=builder --chown=winshaw:winshaw /app/package.json ./package.json

ENV NODE_ENV=production \
    WINSHAW_HOST=0.0.0.0 \
    WINSHAW_PORT=3000 \
    WINSHAW_DATA_DIR=/data \
    WINSHAW_LOCAL_DIR=/data/workspace

USER winshaw
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS --noproxy '*' http://127.0.0.1:3000/healthz || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/server/index.cjs"]
