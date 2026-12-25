# Rust is a build dependency only. The nodejs Wasm target is identical for both runtime CPUs.
FROM --platform=$BUILDPLATFORM rust:1.91.1-bookworm AS core
ARG BUILDARCH
WORKDIR /core
RUN rustup target add wasm32-unknown-unknown
RUN set -eu; case "$BUILDARCH" in \
    amd64) arch=x86_64; sha=b391448c4926ac4b11425a6752484d85164e72489d97804461d5e868c643b88a ;; \
    arm64) arch=aarch64; sha=26bec5b1e7ba80e0fd65e5d9f4c88c304f04d9c08d2a4da32ab31af8e2fee8eb ;; \
    *) exit 1 ;; esac; \
    name=wasm-bindgen-0.2.105-$arch-unknown-linux-musl; \
    curl -fsSL --retry 3 "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.105/$name.tar.gz" -o cli.tar.gz; \
    echo "$sha  cli.tar.gz" | sha256sum -c -; \
    tar -xzf cli.tar.gz --strip-components=1 -C /usr/local/bin "$name/wasm-bindgen"
COPY backend/Cargo.toml backend/Cargo.lock ./
RUN mkdir src && touch src/lib.rs && cargo fetch --locked
COPY backend/src ./src
RUN cargo build --release --locked --target wasm32-unknown-unknown \
    && wasm-bindgen --target nodejs --out-dir pkg --out-name winshaw target/wasm32-unknown-unknown/release/winshaw_core.wasm \
    && echo '{"type":"commonjs"}' > pkg/package.json

# Build frontend and server bundle natively on the build host for fast cross-builds (e.g. arm64 Mac -> linux/amd64).
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS builder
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
COPY --from=core /core/pkg ./backend/pkg
RUN pnpm exec vite build && node scripts/build-web.mjs && rm -f dist/server/*.map

# Runtime dependencies are pure JavaScript (ssh2 without optional native builds; excludes Electron and Playwright).
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS deps
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

# Target runtime stage (defaults to linux/amd64 when built with --platform linux/amd64 or docker compose).
FROM node:22-bookworm-slim AS runtime
ARG DEBIAN_MIRROR=""
WORKDIR /app
RUN if [ -n "$DEBIAN_MIRROR" ]; then sed -i "s|http://deb.debian.org|$DEBIAN_MIRROR|g" /etc/apt/sources.list.d/debian.sources; fi \
  && apt-get -o Acquire::Retries=5 update \
  && apt-get -o Acquire::Retries=5 install -y --no-install-recommends bash ca-certificates lrzsz openssh-client python3 tini \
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
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/server/index.cjs"]
