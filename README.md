# winshaw

**winshaw 0.5.13 正式版** 提供 macOS 和浏览器 SSH 终端、SFTP 文件工作区与 AI 助手。`main` 分支的 Rust 工作区是主项目，包含桌面应用、Web 服务和界面。

[GitHub Releases](https://github.com/shacklescn/winshaw/releases/tag/v0.5.13) · [Apple Silicon 安装包](https://github.com/shacklescn/winshaw/releases/download/v0.5.13/winshaw-0.5.13-arm64.dmg) · [Docker Hub](https://hub.docker.com/r/qinwenxiang/winshaw/tags) · [升级说明](docs/RUST.md) · [验证记录](docs/VALIDATION-0.5.13.md)

## 0.5.13 更新

- **修复共享网络下的更新检查**　直接从最新正式版附件读取更新清单。GitHub 匿名 API 配额用尽时仍可检查版本、下载和安装。
- **Mac 自动检查更新**　启动时及运行期间每 6 小时检查一次公开的 GitHub 正式版，无需登录。也可以随时打开「帮助 → 检查更新…」。
- **一键安装**　发现新版后显示更新内容和大小。点击「更新并重启」，应用自动下载匹配的 DMG，验签、替换并启动新版。失败时保留或恢复旧版。
- **工作保护**　有活动终端时通过底部「发现新版」提示，避免打断输入。重启会关闭当前终端，请先保存工作。传输期间暂停安装。[更新操作](docs/FEATURES.md#mac-应用更新)

## 安装和升级

- **Mac** 下载 DMG 后核对发布页的 `SHA256SUMS`。结束传输、退出旧版，打开镜像，将 `winshaw.app` 拖到同一窗口的 `Applications`（应用程序）快捷方式上。支持 Apple Silicon，采用本地临时签名，尚未通过 Apple 公证。
- **从 0.5.12 升级** 可在「帮助 → 检查更新…」中安装。若遇到 GitHub 限流，请直接下载 0.5.13 的 DMG 手动更新一次。
- **从 0.5.0 至 0.5.11 升级** 首次安装 0.5.13 需要手动替换应用。保留本机配置和钥匙串项目，后续可在应用内更新。
- **从 0.4.7 升级** 保留旧数据目录和钥匙串项目。在原来的 macOS 用户下打开新版并允许钥匙串访问，自动迁移已保存的密码、SSH Key 和口令。已使用 Rust 预览版的用户可以继续使用原预览版配置。[详细步骤](docs/RUST.md)
- **Docker** 使用 `docker pull qinwenxiang/winshaw:0.5.13`，同一标签包含 linux/amd64 和 linux/arm64。沿用完整的 `/data` 卷和原密钥来源。预览版用户切换前请核对卷名。[容器部署和离线安装](docs/DOCKER.md)

## 项目结构

| 模块 | 实现 |
| --- | --- |
| `web` | Rust 编写的 egui 界面、终端显示、会话和文件工作区。Mac 原生程序和浏览器 WebAssembly 共用 |
| `native` | Rust 桌面入口、Web 服务、SSH、SFTP、PTY、ZMODEM、密钥库、AI 请求、集成测试 |
| `backend` | Rust 会话数据模型、导入导出、主机指纹、文件与传输规则 |
| `xtask` | Rust 编写的 Web 构建、Mac 应用和 Docker 离线包打包工具 |

本仓库的应用、测试和构建工具源代码均为 Rust。浏览器仍需 Trunk 和 wasm-bindgen 在构建时生成 HTML 入口和 JavaScript 加载、平台绑定代码。发布包中包含这些生成文件。Mac 客户端和 Web 服务均为独立的原生程序，运行时无需 Node.js 或 Electron。配置文件、图标、字体、系统库和第三方依赖另计。

## 本地开发

在 Mac 上安装 Rust 1.91.1 和 Xcode 命令行工具后，运行开发版或构建本机架构的安装包。

```sh
cargo run --locked -p winshaw --bin winshaw
cargo run --locked -p xtask -- mac
```

交付文件统一放在主项目的 `releases/` 目录。即使从 Git 关联工作树打包，也会使用主工作树的目录。运行 `cargo run -q --locked -p xtask -- release-dir` 可查看绝对路径。Apple Silicon 安装包位于 `releases/winshaw-0.5.13-arm64.dmg`，应用位于 `releases/0.5.13/mac-arm64/winshaw.app`。

在本机启动浏览器版，先通过终端环境或 `.env` 提供独立的 `WINSHAW_PASSWORD`，再执行以下命令。

```sh
WINSHAW_IMAGE=winshaw-web:0.5.13 docker compose up -d --build
```

访问 [本机工作区](http://127.0.0.1:3000/)。该工作区可操作容器终端和文件，请仅向可信用户提供访问权限。[Docker 构建、更新与数据目录](docs/DOCKER.md)

## 操作

- 点击左侧加号新建会话。在“分组”下拉框直接选择，或点击“新建分组”输入名称。双击会话连接，右键可编辑、复制、收藏、删除。
- 用工具栏断开、重连、切换终端和文件。拖动终端标签调整顺序。Mac 使用 ⌘T 新建本地标签、⌘W 关闭当前标签、⌘+/⌘− 或 Control 加滚轮调整字号、⌘0 恢复。
- “文件”支持双栏拖放、递归复制、传输队列、文件编辑和权限修改。默认按修改日期倒序混排文件和目录。删除在后台运行，可从传输队列停止。远端执行 `sz`、`rz` 可触发 ZMODEM。
- Mac 按 ⌘I 开关 AI 助手，⌘Enter 发送。支持 Ollama 和 OpenAI 兼容接口。连续对话默认最多引用当前模型在本标签最近 4 轮问答，可在输入区下方关闭。[使用方法和数据范围](docs/FEATURES.md#ai-助手)

详见[功能与限制](docs/FEATURES.md)、[构建与测试](docs/RUST.md)和[本次验证记录](docs/VALIDATION-0.5.13.md)。
