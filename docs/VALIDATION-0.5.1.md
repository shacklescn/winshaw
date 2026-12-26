# winshaw 0.5.1 正式版验证记录

## Rust 与界面

- 使用 Rust 1.91.1 和锁定的依赖构建 macOS 客户端、WebAssembly 界面与 Web 服务。格式检查、全工作区 Clippy 及 WebAssembly Clippy 通过。
- `cargo test --workspace --locked -- --include-ignored` 共 40 项通过，零失败、零跳过。覆盖 SSH、SFTP、主机指纹、凭据迁移、终端、lrzsz 双向传输、浏览器操作和安装包布局。
- 用混排会话名、纯英文名称和超长名称检查浅色、深色及选中状态。另一次设置 `WINSHAW_TEST_RETINA=1` 和独立截图目录，使用两倍像素密度运行 Chrome 测试，包含 1060 × 700 窗口、关闭长标签、分组选择、新建会话、本地终端和文件管理。测试使用临时配置与回环 SSH 服务。

## Mac

Apple Silicon 安装包通过 `hdiutil verify`。只读挂载后，确认版本为 0.5.1，`Applications` 指向 `/Applications`，应用与本机打包目录逐文件一致。`codesign --verify --strict --deep` 验证通过。直接从挂载卷启动应用，使用独立测试目录核对会话列表，未访问真实用户凭据。应用使用本地临时签名，没有 Developer ID 签名或 Apple 公证。

## Docker 与离线包

同一镜像索引包含 linux/amd64 和 linux/arm64。在 Apple Silicon 上分别启动两种架构的临时容器，使用独立 Chrome 配置测试登录、分组选择、会话保存、本地终端和文件面板。两个平台均通过，amd64 测试使用 Docker Desktop 的架构模拟。

检查了两个离线包中的 OCI 索引、配置、平台和各层 SHA-256。双架构包重新导入后，索引与构建结果一致，单架构包与双架构包的 amd64 清单一致。

| 镜像 | 摘要 |
| --- | --- |
| `qinwenxiang/winshaw:0.5.1` | `sha256:6191e19ee52dcc0a13e5f81ac72aed69b67f678ba04dffca2e00ae9df2cff238` |
| `linux/amd64` | `sha256:e0708710ef049f9e1ba4c126767691de1259a3d33fe369451756fa5caab977bf` |
| `linux/arm64` | `sha256:d8c334496bacfe99bac5d48d53f9596b4c664555ef61e418c8ea48d2d8680b1b` |

## 发布文件

| 文件 | SHA-256 |
| --- | --- |
| `winshaw-0.5.1-arm64.dmg` | `192ca228afe6541089c5ea756e83a7e58ed051fc6239a33d9df1b656f6f65cb4` |
| `winshaw-web-0.5.1-linux-amd64-arm64.tar.gz` | `93de464d856eb65e2c9cdcdce239474a19510be7d305b49a36926e4edb7b6c61` |
| `winshaw-web-0.5.1-linux-amd64.tar.gz` | `46e1cb2c3d67aa1eab6698f115b3d992d9aaf1c8020cafbe73543df21ab85528` |
