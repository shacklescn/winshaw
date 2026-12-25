FROM --platform=$BUILDPLATFORM rust:1.91.1-bookworm AS browser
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

FROM rust:1.91.1-bookworm AS server
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p winshaw --bin winshaw-web --no-default-features

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini bash && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/winshaw
RUN useradd --create-home --uid 10001 winshaw && install -d -o winshaw -g winshaw -m 700 /data
COPY --from=server /src/target/release/winshaw-web /usr/local/bin/
COPY --from=browser /src/web/dist/ web/dist/
COPY LICENSE assets/NotoSansSC-OFL.txt assets/system-icons.txt web/dist/licenses/
ENV WINSHAW_HOST=0.0.0.0 WINSHAW_PORT=3000 WINSHAW_DATA_DIR=/data WINSHAW_LOCAL_DIR=/data/workspace
USER winshaw
VOLUME ["/data"]
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini","--","/usr/local/bin/winshaw-web"]
