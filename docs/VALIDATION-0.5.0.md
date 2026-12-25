# winshaw 0.5.0 正式版验证记录

## Mac 与 Web

- 使用 0.5.0 重建 macOS、WebAssembly 和双架构 Linux 服务。工作区格式检查、Clippy 和 WebAssembly Clippy 均通过。`cargo test --workspace --locked -- --include-ignored` 连同两项 DMG 回归测试共 36 项通过，零失败、零跳过。
- SSH 和 SFTP 使用临时回环服务。测试包含密码和密钥登录、取消认证、指纹变化、终端换行、SFTP 目录删除、超时、停止与符号链接，以及 lrzsz 双向互通。浏览器测试在独立 Chrome 配置下执行。
- Apple Silicon DMG 通过镜像校验、只读挂载、程序一致性核对和临时签名验证，从挂载卷在隔离目录启动成功。没有 Intel Mac 安装包，未使用 Developer ID 签名或 Apple 公证。
- Linux 镜像分别在 arm64 和 amd64 启动，两个平台各通过一次浏览器登录、会话新建、分组选择、本地终端和文件面板测试。amd64 在 Apple Silicon 上通过 Docker Desktop 运行。

## 0.4.7 升级

Mac 测试使用合成的旧格式凭据和临时目录。全新配置和已打开过预览版的配置均可迁移。在重开工作区后，使用已保存密码和引用的 Ed25519 私钥连接本地测试 SSH 服务，均未出现额外的凭据输入框。另行验证了 RSA PEM、已保存的私钥口令、同名密钥、已有密码保留、目标变更、损坏记录隔离及模拟钥匙串拒绝后的重试。未解密真实用户凭据，真实旧版钥匙串的系统授权仍需用户在首次启动时确认。

Docker 测试运行了两次 `0.4.7 arm64 → 0.5.0 amd64 → 0.4.7 arm64`，分别使用临时卷里的 `.master.key` 与环境变量 `WINSHAW_SECRET_KEY`。用旧版接口保存测试会话、密码、私钥、跳板引用和 AI 配置。切换至新版后核对密码解密、私钥原始字节、跳板关系、字号及 AI 密钥标记，并改名分组。切回旧版后确认分组修改保留，仍能读取密钥。Compose 同项目默认卷名与 0.4.7 一致，也检查了预览版外部卷的配置解析。

## DMG 安装窗口修复

首次发布的 DMG 缺少 `Applications` 快捷方式。重新封装后只读挂载，确认镜像根目录包含 `winshaw.app` 和指向 `/Applications` 的符号链接。应用包内容与首次发布逐文件比对一致，签名验证通过。安装包校验值以下表和发布页的 `SHA256SUMS` 为准。Docker 离线包不变。

## 产物

三个下载文件的 SHA-256 均已验证。递归读取离线包内的 OCI 索引，核对各架构、配置和每层内容摘要，实际重新导入了双架构包。

| 文件 | SHA-256 |
| --- | --- |
| `winshaw-0.5.0-arm64.dmg` | `29756aaab42e277d24046122d5c43f2f6f75643411ead1d4053e00f2f97697c8` |
| `winshaw-web-0.5.0-linux-amd64-arm64.tar.gz` | `1559cd035d53dd95119182e87843a2ea4951512164565452a3a4c2412c88d4e2` |
| `winshaw-web-0.5.0-linux-amd64.tar.gz` | `36c6f87e2da43e5a7935db82d4f636436a734d154c0133d904e00ebf63404b39` |

本次构建的双架构索引为 `sha256:52b02e915d1d1791ac81a17da498b1e2fbbb078db2f4e5002e5792fdfbeba8ff`。详见 [Mac 迁移和开发说明](RUST.md)、[容器升级步骤](DOCKER.md)和[功能与限制](FEATURES.md)。
