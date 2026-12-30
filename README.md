# winshaw

**winshaw 0.5.10 正式版** 提供 macOS 和浏览器 SSH 终端、SFTP 文件工作区与 AI 助手。`main` 分支的 Rust 工作区是主项目，包含桌面应用、Web 服务和界面。

[GitHub Releases](https://github.com/shacklescn/winshaw/releases/tag/v0.5.10) · [Apple Silicon 安装包](https://github.com/shacklescn/winshaw/releases/download/v0.5.10/winshaw-0.5.10-arm64.dmg) · [Docker Hub](https://hub.docker.com/r/qinwenxiang/winshaw/tags) · [升级说明](docs/RUST.md) · [验证记录](docs/VALIDATION-0.5.10.md)

## 0.5.10 更新

- **拖动分屏**　把顶部标签拖到终端的左、右、上、下边缘，出现蓝色预览后松手。每个区域都可以继续拆分。拖到另一分区中央可将标签移入该组。
- **快速排列**　在“标签”菜单里选择“平铺所有标签”“左右排列”或“上下排列”。拖动分隔线调整大小，双击恢复均分。“合并所有标签组”会保留已打开的会话。[分屏操作](docs/FEATURES.md#终端分屏)
- **会话管理器**　启动或重新打开侧栏时默认收起“所有会话”和各个分组。搜索会临时展开匹配项，清空搜索后恢复之前的展开状态。
- **终端输入**　修复关闭菜单时 Esc 传到 Shell、分屏滚轮事件发错终端，以及上下分屏时底部提示符被裁掉的问题。

## 安装和升级

- **Mac** 下载 DMG 后核对发布页的 `SHA256SUMS`。结束传输、退出旧版，打开镜像，将 `winshaw.app` 拖到同一窗口的 `Applications`（应用程序）快捷方式上。支持 Apple Silicon，采用本地临时签名，尚未通过 Apple 公证。
- **从 0.5.0 至 0.5.9 升级** 退出旧版，替换应用，保留本机配置和钥匙串项目即可。
- **从 0.4.7 升级** 保留旧数据目录和钥匙串项目。在原来的 macOS 用户下打开新版并允许钥匙串访问，自动迁移已保存的密码、SSH Key 和口令。已使用 Rust 预览版的用户可以继续使用原预览版配置。[详细步骤](docs/RUST.md)
- **Docker** 使用 `docker pull qinwenxiang/winshaw:0.5.10`，同一标签包含 linux/amd64 和 linux/arm64。沿用完整的 `/data` 卷和原密钥来源。预览版用户切换前请核对卷名。[容器部署和离线安装](docs/DOCKER.md)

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

交付文件统一放在主项目的 `releases/` 目录。即使从 Git 关联工作树打包，也会使用主工作树的目录。运行 `cargo run -q --locked -p xtask -- release-dir` 可查看绝对路径。Apple Silicon 安装包位于 `releases/winshaw-0.5.10-arm64.dmg`，应用位于 `releases/0.5.10/mac-arm64/winshaw.app`。

在本机启动浏览器版，先通过终端环境或 `.env` 提供独立的 `WINSHAW_PASSWORD`，再执行以下命令。

```sh
WINSHAW_IMAGE=winshaw-web:0.5.10 docker compose up -d --build
```

访问 [本机工作区](http://127.0.0.1:3000/)。该工作区可操作容器终端和文件，请仅向可信用户提供访问权限。[Docker 构建、更新与数据目录](docs/DOCKER.md)

## 操作

- 点击左侧加号新建会话。在“分组”下拉框直接选择，或点击“新建分组”输入名称。双击会话连接，右键可编辑、复制、收藏、删除。
- 用工具栏断开、重连、切换终端和文件。拖动终端标签调整顺序。Mac 使用 ⌘T 新建本地标签、⌘W 关闭当前标签、⌘+/⌘− 或 Control 加滚轮调整字号、⌘0 恢复。
- “文件”支持双栏拖放、递归复制、传输队列、文件编辑和权限修改。默认按修改日期倒序混排文件和目录。删除在后台运行，可从传输队列停止。远端执行 `sz`、`rz` 可触发 ZMODEM。
- Mac 按 ⌘I 开关 AI 助手，⌘Enter 发送。支持 Ollama 和 OpenAI 兼容接口。连续对话默认最多引用当前模型在本标签最近 4 轮问答，可在输入区下方关闭。[使用方法和数据范围](docs/FEATURES.md#ai-助手)

详见[功能与限制](docs/FEATURES.md)、[构建与测试](docs/RUST.md)和[本次验证记录](docs/VALIDATION-0.5.10.md)。
