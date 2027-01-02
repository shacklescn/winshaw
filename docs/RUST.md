# winshaw 0.5.14 升级和开发指南

0.5.12 加入 Mac 自动更新。0.5.13 改用最新正式版附件检查更新。0.5.12 若遇 GitHub 限流，可直接安装 0.5.14。[操作与限制](FEATURES.md#mac-应用更新)

## 从 0.5.0 至 0.5.13 更新

先结束传输并退出旧版。使用原来的 Mac 账户替换应用，保留本机配置目录和钥匙串项目。0.5.14 沿用 0.5.7 至 0.5.13 的多模型配置，也能直接读取更早版本的单模型配置和已保存的 API 密钥，无需重新导入会话或密钥。首次保存其他模型时会在同一份 `ai.json` 中保留原配置。0.5.6 及更早版本只识别当前模型，请勿用这些版本覆盖多模型配置。Docker 更新时请沿用原来的数据卷和密钥配置。

## 数据与迁移

Mac 的默认配置目录是 `~/Library/Application Support/Winshaw Rust/`。当该目录尚无 `state.json` 且未设置 `WINSHAW_DATA_DIR` 时，程序从 `~/Library/Application Support/winshaw/` 读取旧的会话、分组、书签、命令、设置和主机指纹。旧目录保持原状。两个程序后续的配置各自保存。

从 0.4.7 升级时，先退出两个版本，在原来的 macOS 用户下打开 0.5.14。保留旧配置和钥匙串项目。若系统请求访问 `winshaw Safe Storage` 或新版保险库，请核对发起访问的是你刚启动的 winshaw，再允许访问。取消或锁定时，应用保留原文件，下次启动会重试。

- 已使用 0.5 预览版时，请先退出 `winshaw Rust.app`。正式版继续使用同一份 Rust 配置。alpha.1 至 alpha.3 会补齐缺失的凭据，alpha.4 已完成的迁移不会重复。无需删除新版目录、导出私钥或逐项重新选择。设置了 `WINSHAW_DATA_DIR` 的自定义实例不读取默认用户资料。
- 会话 ID、目标主机、端口、用户名、跳板、认证方式和私钥来源需要匹配。改名或移动分组不影响匹配。保存的 SSH Key 沿用原 ID，同名但不同 ID 会另加后缀。使用密钥库的会话会忽略旧的密码残留。
- 只补充缺失的已保存密码和口令。按路径引用的私钥仍需保留原文件。未保存过的口令仍会提示输入。若新版尚未配置 AI，会连同原服务配置迁移已保存的 AI API 密钥。
- 迁移在本机完成。应用只读旧配置，用新版钥匙串主密钥重新加密，再写入独立目录。`upgrade-0.4.7.json` 记录完成状态或待重试的项目编号。已完成的迁移不会在下次启动时恢复你主动删除的凭据。若报告未完成，请检查旧文件与钥匙串访问权限后重启。
- 会话导出文件仍不含凭据。仅复制 JSON 到另一台没有原钥匙串的 Mac 无法恢复密码。容器升级请参阅 [Docker 数据卷说明](DOCKER.md)。

首次 SSH 连接和主机指纹变化时会弹窗。先核对主机身份再确认。取消会终止当次连接。测试时可以设置 `WINSHAW_DATA_DIR` 指向独立空目录，跳过自动读取旧配置。

## 回到旧版

若需要回到 0.4.7，结束传输并退出 0.5.14，再安装 [0.4.7](https://github.com/shacklescn/winshaw/releases/tag/v0.4.7)。Mac 旧版仍读取原来的 winshaw 目录。升级后在 0.5 内新建的会话、修改的凭据和指纹不会自动写回旧版。Docker 更换版本前请先停用现有实例，沿用同一数据卷和密钥来源。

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

Mac 安装包、应用、Docker 离线包及 `SHA256SUMS` 统一写入主工作树根目录下的 `releases/`。从关联工作树运行时会自动定位主目录。直接解压的源码使用解压目录。构建缓存仍由 Cargo 和 Trunk 管理。

```sh
out="$(cargo run -q --locked -p xtask -- release-dir)"
cargo run --locked -p xtask -- mac
codesign --verify --strict "$out/0.5.14/mac-arm64/winshaw.app"
hdiutil verify "$out/winshaw-0.5.14-arm64.dmg"
test -s "$out/winshaw-0.5.14-arm64.dmg.sig"
(cd "$out" && shasum -a 256 -c SHA256SUMS)
```

同一版本重新打包会替换同名文件并更新当前版本校验清单。Docker 离线包生成方法见[容器构建](DOCKER.md#本地双架构构建)。

Mac 打包命令按本机架构生成应用和 DMG。生成后会校验镜像并只读挂载，检查 `winshaw.app` 和指向 `/Applications` 的快捷方式。通过检查并卸载后才会替换目标 DMG。可用 `cargo test --locked -p xtask` 在 macOS 上复测。本次安装包使用临时签名，未使用 Developer ID 签名，尚未通过 Apple 公证。更换程序版本时系统可能再次询问钥匙串权限。

## 发布可自动安装的 Mac 更新

1. 使用比已发布版本更高的三段式版本号。在主分支生成对应的 `v主.次.修订` 标签。
2. 在持有原发布密钥的 Mac 上运行上面的打包命令。`xtask mac` 使用 `~/Library/Application Support/Winshaw Release/ed25519.pk8` 签名，私钥权限为 `0600`。仓库仅保存 `assets/update-ed25519.pub` 公钥。其他构建机没有私钥时只能生成手动安装包。
3. 将 DMG、对应的 `.dmg.sig` 和 `SHA256SUMS` 一起添加到 GitHub 正式版。双架构 Docker 离线包也放到同一版。以 Apple Silicon 为例，0.5.14 的两个 Mac 附件是 `winshaw-0.5.14-arm64.dmg` 和 `winshaw-0.5.14-arm64.dmg.sig`。签名是覆盖整个 DMG 的 64 字节原始 Ed25519 签名，重新打包后应同时更换签名与校验清单。
4. 将附件齐全的正式版设为 Latest，并检查匿名访问、附件大小、SHA-256 和签名。0.5.13 起，客户端先下载 [SHA256SUMS](https://github.com/shacklescn/winshaw/releases/latest/download/SHA256SUMS)，按架构匹配清单里的 DMG 和同名签名。请保留 `xtask` 生成的文件名、双空格分隔符和校验值。下载时使用明确的版本标签，避免发布切换时混用不同版本的文件。[GitHub 最新正式版接口](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)仅用于补充更新说明和包大小，接口不可用时会直接查询安装包大小。

发布密钥与 Apple Developer ID 用途不同。请保护发布私钥，切勿上传或随包分发。`xtask init-update-key` 仅供首次建立独立发布渠道使用，不会覆盖已有密钥。不要直接替换已上线的公钥，已安装的客户端无法验证新密钥的签名。
