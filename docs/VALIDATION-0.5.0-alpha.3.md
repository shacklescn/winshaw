# winshaw 0.5.0-alpha.3 验证记录

在 Apple Silicon Mac 上使用隔离的 Chrome 配置、临时数据目录和本机回环 SSH 服务。未连接用户的服务器，未替换已安装的应用。

## 登录和取消

| 场景 | 实测结果 |
| --- | --- |
| 取消密码输入 | 输了一部分密码后点击“取消”，当前标签直接显示“已取消连接”和“重新连接”。没有第二次确认或错误日志 |
| 再次连接 | 点击终端中的“重新连接”，密码框为空。按 Esc 关闭后，仍能从工具栏再次发起连接 |
| 密码错误 | 使用无效测试密码，看到新版 SSH 认证失败提示。按 Esc 关闭后重试，使用正确密码连接成功 |
| 主机指纹变化 | 后端测试拒绝变更时收到 `cancelled: true`，错误消息为空。后续连接仍需确认变更 |
| 其他检查 | Chrome 测试还覆盖了会话新建、分组选择、本地终端、SFTP 下载和删除临时远端目录 |

## 构建和回归

- `cargo fmt --all -- --check`、工作区 Clippy 和 WebAssembly Clippy 均通过。`cargo test --workspace --locked -- --include-ignored` 共 24 项通过，包含实际 lrzsz 互通、SFTP 超时与停止测试。
- Mac 安装包 `release/rust/winshaw-0.5.0-alpha.3-aarch64.dmg` 的 SHA-256 为 `cd0b4b591c2e81c4c1b790f896fe76a0824bf5bf00ddf8a849b0d9f472041a7a`。镜像校验后只读挂载，验证了临时签名和程序一致性，并从挂载卷启动。未做 Apple 公证或 Intel Mac 验证。以上界面交互在共享的 Web 版界面实测。
- 本地镜像 `winshaw-web:0.5.0-alpha.3` 的多架构索引为 `sha256:f63ed4f35a4369cc37c69f272244b8d27538b55e710e668954d8ef0095523dd2`。双架构服务端与本地生成的最终 WebAssembly 产物一起打包。`linux/arm64` 和模拟运行的 `linux/amd64` 均通过工作区登录、会话新建、分组、本地终端和文件视图的浏览器测试。Compose 配置检查通过。未推送到远端。
- 本地 `release/rust/preview-alpha3/` 保留取消、重连、Esc 和认证失败截图。构建产物及截图不进入版本控制。

复验命令见 [Rust 开发说明](RUST.md)。
