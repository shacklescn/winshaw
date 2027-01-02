FROM --platform=$BUILDPLATFORM rust:1.91.1-bookworm@sha256:c1e5f19e773b7878c3f7a805dd00a495e747acbdc76fb2337a4ebf0418896b33 AS browser
WORKDIR /src
RUN rustup target add wasm32-unknown-unknown
ARG BUILDARCH
RUN case "$BUILDARCH" in \
  amd64) arch=x86_64; trunk=a67f4054b249fe9acc5fabc25de1aebf19783aca3ad6ff64bf34d7da44d0ea20; bindgen=b391448c4926ac4b11425a6752484d85164e72489d97804461d5e868c643b88a ;; \
  arm64) arch=aarch64; trunk=e8e2a2bb423ce6702ab9f4f02f8c9ae99d790f0301f7634e986b2dd8706019cc; bindgen=26bec5b1e7ba80e0fd65e5d9f4c88c304f04d9c08d2a4da32ab31af8e2fee8eb ;; \
  *) exit 1 ;; esac && \
  name=wasm-bindgen-0.2.105-$arch-unknown-linux-musl && \
  curl -fsSL --retry 3 "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.105/$name.tar.gz" -o bindgen.tar.gz && \
  echo "$bindgen  bindgen.tar.gz" | sha256sum -c - && \
  tar -xzf bindgen.tar.gz --strip-components=1 -C /usr/local/bin "$name/wasm-bindgen" && \
  curl -fsSL --retry 3 "https://github.com/trunk-rs/trunk/releases/download/v0.21.14/trunk-$arch-unknown-linux-musl.tar.gz" -o trunk.tar.gz && \
  echo "$trunk  trunk.tar.gz" | sha256sum -c - && \
  tar -xzf trunk.tar.gz -C /usr/local/bin trunk
COPY . .
RUN cargo run --locked -p xtask -- web

# Use the same musl ABI for the server and runtime on both platforms.
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS base
RUN apk upgrade --no-cache

FROM base AS server
RUN apk add --no-cache cargo gcc musl-dev && cargo -V && rustc -vV
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p winshaw --bin winshaw-web --no-default-features

FROM base AS runtime
# Keep the existing volume owner and interactive Bash terminal across upgrades.
RUN apk add --no-cache bash ca-certificates libgcc tini && \
    addgroup -g 10001 winshaw && adduser -D -u 10001 -G winshaw -s /bin/bash winshaw && \
    mkdir -m 700 /data && chown winshaw:winshaw /data
WORKDIR /opt/winshaw
COPY --from=server /src/target/release/winshaw-web /usr/local/bin/
COPY --from=browser /src/web/dist/ web/dist/
COPY LICENSE assets/NotoSansSC-OFL.txt assets/system-icons.txt web/dist/licenses/
ENV LANG=C.UTF-8 SHELL=/bin/bash WINSHAW_HOST=0.0.0.0 WINSHAW_PORT=3000 WINSHAW_DATA_DIR=/data WINSHAW_LOCAL_DIR=/data/workspace
USER winshaw
VOLUME ["/data"]
EXPOSE 3000
ENTRYPOINT ["/sbin/tini","--","/usr/local/bin/winshaw-web"]
