# winshaw

winshaw 是一款支持 macOS 和浏览器的 SSH 终端与 SFTP 文件管理器。本分支为 **0.5.0-alpha.4 Rust 预览版**。正式版 [0.4.7](https://github.com/shacklescn/winshaw/releases/tag/v0.4.7) 继续独立使用。

| 模块 | 实现 |
| --- | --- |
| `web` | Rust 编写的 egui 界面、终端显示、会话和文件工作区。Mac 原生程序和浏览器 WebAssembly 共用 |
| `native` | Rust 桌面入口、Web 服务、SSH、SFTP、PTY、ZMODEM、密钥库、AI 请求、集成测试 |
| `backend` | Rust 会话数据模型、导入导出、主机指纹、文件与传输规则 |
| `xtask` | Rust 编写的 Web 构建及 Mac 应用打包工具 |

本仓库的应用、测试和构建工具源代码均为 Rust。浏览器仍需 Trunk 和 wasm-bindgen 在构建时生成 HTML 入口和 JavaScript 加载、平台绑定代码。发布包中包含这些生成文件。Mac 客户端和 Web 服务均为独立的原生程序，运行时无需 Node.js 或 Electron。配置文件、图标、字体、系统库和第三方依赖另计。

## 快速开始

在 Mac 上安装 Rust 1.91.1 和 Xcode 命令行工具后，运行开发版或构建本机架构的安装包。

```sh
cargo run --locked -p winshaw --bin winshaw
cargo run --locked -p xtask -- mac
```

应用位于 `release/rust/winshaw Rust.app`。DMG 使用本地临时签名，尚未通过 Apple 公证。从 0.4.7 升级时请保留原数据目录和钥匙串项目。在同一 Mac 用户下打开新版，允许钥匙串访问后，已保存的密码、SSH Key 和口令会自动迁移。已经启动过旧预览版也能补齐缺失凭据，详见[迁移说明](docs/RUST.md)。

在本机启动浏览器版，先通过终端环境或 `.env` 提供独立的 `WINSHAW_PASSWORD`，再执行以下命令。

```sh
docker compose up -d --build
```

访问 [本机工作区](http://127.0.0.1:3000/)。该工作区可操作容器终端和文件，请仅向可信用户提供访问权限。[Docker 构建、更新与数据目录](docs/DOCKER.md)

## 操作

- 点击左侧加号新建会话。在“分组”下拉框直接选择，或点击“新建分组”输入名称。双击会话连接，右键可编辑、复制、收藏、删除。
- 用工具栏断开、重连、切换终端和文件。拖动终端标签调整顺序。Mac 使用 ⌘T 新建本地标签、⌘W 关闭当前标签、⌘+/⌘− 或 Control 加滚轮调整字号、⌘0 恢复。
- “文件”支持双栏拖放、递归复制、传输队列、文件编辑和权限修改。默认按修改日期倒序混排文件和目录。删除在后台运行，可从传输队列停止。远端执行 `sz`、`rz` 可触发 ZMODEM。
- “AI 助手”仅在主动发送时提交问题和明确选取的上下文。可使用兼容接口或本机 Ollama。生成的命令可先放入原会话的编辑区，需要手动发送。

详见[功能与限制](docs/FEATURES.md)、[构建与测试](docs/RUST.md)和[本次验证记录](docs/VALIDATION-0.5.0-alpha.4.md)。
