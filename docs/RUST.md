# Rust 预览版

## 数据与迁移

Mac 的默认配置目录是 `~/Library/Application Support/Winshaw Rust/`。当该目录尚无 `state.json` 且未设置 `WINSHAW_DATA_DIR` 时，程序从 `~/Library/Application Support/winshaw/` 读取旧的会话、分组、书签、命令、设置和主机指纹。旧目录保持原状。两个程序后续的配置各自保存。

旧版使用 Electron 安全存储。新版使用 macOS 钥匙串中的独立主密钥，首次保存凭据时才会创建。密码、AI API 密钥和加密私钥不能自动沿用。可用原版导出单个 SSH Key，在新版导入后编辑相关会话，重新选择密钥。导出的私钥保持原始口令保护状态。无口令的私钥文件含明文，请妥善保管。

首次 SSH 连接和主机指纹变化时会弹窗。先核对主机身份再确认。取消会终止当次连接。测试时可以设置 `WINSHAW_DATA_DIR` 指向独立空目录，跳过自动读取正式版。

## 开发与验证

使用 Cargo 工作区根目录的 `Cargo.lock`。Mac 构建需要 Xcode 命令行工具。开发 Web UI 还需要 Rust 的 WebAssembly 目标、Trunk 0.21.14 和 wasm-bindgen CLI 0.2.105。

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked --version 0.21.14 trunk
cargo install --locked --version 0.2.105 wasm-bindgen-cli
cargo run --locked -p xtask -- web
cargo run --locked -p winshaw --no-default-features --bin winshaw-web
```

Web 服务默认监听 `127.0.0.1:3000`。改为外部监听必须设置 `WINSHAW_PASSWORD`。浏览器产物生成在 `web/dist/`。开发期可将 `web` 换成 `web-dev`。

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo clippy -p winshaw-ui --target wasm32-unknown-unknown --locked -- -D warnings
cargo test --workspace --locked
cargo test --locked -p winshaw --test browser -- --ignored
LRZSZ_BIN=/path/to/lrzsz/bin cargo test --locked -p winshaw --test modem -- --ignored
```

浏览器测试默认使用已构建的 `web/dist` 和临时 Chrome 配置，可用 `CHROME` 指定程序路径。构建本地容器镜像后，在浏览器测试命令前添加 `WINSHAW_TEST_PLATFORM=linux/arm64` 或 `WINSHAW_TEST_PLATFORM=linux/amd64` 即可测试相应容器，临时容器只发布到本机，测试结束后清理。ZMODEM 互通测试需要 `LRZSZ_BIN` 下的 `lrz` 和 `lsz`。SSH 夹具只绑定本机回环地址。真实 SFTP 测试需要 macOS 的 `/usr/libexec/sftp-server` 或 Linux 的 `/usr/lib/openssh/sftp-server`。

## 打包

```sh
cargo run --locked -p xtask -- mac
codesign --verify --strict "release/rust/winshaw Rust.app"
hdiutil verify release/rust/winshaw-0.5.0-alpha.1-aarch64.dmg
```

Mac 打包命令按本机架构生成应用和 DMG。预览版使用临时签名，无法提供 Developer ID 和公证保证。生产签名及跨版本钥匙串访问需要单独验收。
