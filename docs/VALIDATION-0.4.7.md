# Winshaw 0.4.7 正式版验证

本版延续 0.4.7-rust.1 的界面和操作方式，使用 Rust 编译的 WebAssembly 处理 Mac 和 Web 的共同业务逻辑。平台端继续使用 Electron、Node.js、ssh2 与现有凭据存储。发布镜像的服务端构建已排除调试用源码映射文件。

## 构建和回归

- `cargo fmt --check`、Clippy、TypeScript 类型检查通过。7 个 Rust 测试、175 个项目测试全部通过，无跳过项。Mac 与 Web 构建目录中的 Wasm 文件按字节一致。
- Apple Silicon 打包应用通过 11 组实测，涵盖启动和重启、真实 SSH 与 SFTP、lrzsz、钥匙串与私钥、指纹变动、分组与导出、终端尺寸和滚轮、AI 面板、拖拽传输和 Mac 快捷键。
- 浏览器使用普通 HTTP 主机名新建会话，完成保存、刷新、重启、SSH 登录、主机确认、复制渠道、SFTP 编辑、会话导出和退出。SSH PTY 的 `sz` 与 `rz` 通过多文件、空文件、字节一致性及取消恢复验证。
- Docker Desktop 运行 `linux/amd64` 和 `linux/arm64` 镜像。两端均返回版本 0.4.7，浏览器在容器终端完成上传下载、一次性链接和取消恢复测试。已检查双架构及单独 AMD64 离线包的架构清单，并实际重新导入双架构包。
- Mac 安装包通过 `codesign --verify --deep --strict` 与 `hdiutil verify`。DMG 和两个离线包均通过 SHA-256 校验。

## 数据兼容

使用隔离的临时目录和卷分别运行以下序列，未读取现有用户会话或私钥。

| 环境 | 升级和回退路径 | 结果 |
| --- | --- | --- |
| Mac 和 Docker | 0.4.6 → 0.4.7 → 0.4.6 | 通过 |
| Mac 和 Docker | 0.4.7-rust.1 → 0.4.7 → 0.4.7-rust.1 | 通过 |

检查了空分组、会话、跳板引用、保存凭据标记、AI 密钥标记、主题、字号和新版本修改的分组名称，并核对了私钥导出的原始字节。Docker 往返测试在 ARM64 和 AMD64 之间共用一个临时数据卷，各实例按顺序启动。详见 [复测方法](RUST.md#验证版本兼容性)。

## 验证边界

Mac 包采用本机临时签名，未通过 Apple 公证。Mac 仅验证 Apple Silicon。AMD64 容器在 Apple Silicon 上通过 Docker Desktop 运行。SSH 与 AI 使用本地测试服务，未使用生产主机、实际云端 API 密钥或线上数据卷。
