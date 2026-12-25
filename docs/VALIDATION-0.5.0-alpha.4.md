# winshaw 0.5.0-alpha.4 验证记录

## 凭据升级

本次在 Apple Silicon Mac 上使用临时数据目录、合成凭据和仅绑定回环地址的 SSH 服务。Mac 历史密文读取逻辑按 Chromium 的 [macOS 钥匙串实现](https://raw.githubusercontent.com/chromium/chromium/main/components/os_crypt/async/browser/keychain_key_provider.mm) 和 [v10 读写实现](https://raw.githubusercontent.com/chromium/chromium/main/components/os_crypt/async/common/encryptor.cc) 核对。旧版主密钥在测试中由测试函数提供。没有解密用户的真实凭据、连接用户服务器或替换现有应用。

| 场景 | 实测结果 |
| --- | --- |
| 初次升级与补迁 | 对新目录和已存在的 0.5 会话配置分别验证，已保存密码可在重启后使用。完成迁移后主动清除密码，再次启动不会恢复 |
| SSH 登录 | 旧格式合成密码、Ed25519 密钥以及已信任的主机指纹迁移后，重开配置并实际连接本机临时 SSH 服务。两次均直接收到连接成功事件，未弹出认证或指纹确认 |
| 密钥引用 | 已保存口令的加密 Ed25519 私钥可以解锁。导入后 ID 保留，同名不同 ID 的新版 Key 保留。独立生成的 RSA PEM 私钥与 OpenSSH 指纹匹配 |
| 已修改配置 | 既有密码和会话重命名保留。更换目标的会话不获取旧密码，已删除会话不会重建。已引用密钥库的会话忽略旧版残留密码 |
| 异常恢复 | 模拟拒绝访问后重新启动可继续迁移。单个损坏记录不影响正常密码，重试仅处理未完成项。旧密钥库损坏时密码仍可迁移 |
| 其他凭据 | 路径私钥口令和 AI 配置及 API 密钥测试通过。验证 UI 快照及写入文件没有明文测试凭据 |
| Web 旧卷 | 用 0.4.7 服务器源码生成两条测试密文，分别验证文件主密钥和环境变量派生密钥。检查 Compose 默认卷和自定义旧卷的名称解析 |

## 回归和构建

- 格式、工作区 Clippy、WebAssembly Clippy 通过。`cargo test --workspace --locked -- --include-ignored` 共 34 项通过，包含 10 项升级兼容测试、Chrome 操作、SSH、SFTP 和 lrzsz。
- `release/rust/winshaw-0.5.0-alpha.4-aarch64.dmg` 的 SHA-256 为 `98d57b615eebf59169a436988b5e9bb4dca9e7ce61005eca88069b9e0e1751b9`。校验镜像并只读挂载，核对程序与临时签名，使用隔离目录启动通过。尚未验证真实旧钥匙串授权、Intel Mac 或 Apple 公证。
- `winshaw-web:0.5.0-alpha.4` 本地索引为 `sha256:21c719d5b4a1424ac87954a437ceb215b8e815b7cebb577c705bfeafd640214c`。linux/arm64 和模拟的 linux/amd64 容器分别通过浏览器登录、会话管理、终端和文件视图测试。没有挂载用户的真实旧卷，镜像未推送。

迁移操作和复验方法见 [Rust 开发说明](RUST.md) 和 [Docker 升级说明](DOCKER.md)。
