# winshaw 0.5.13 正式版验证记录

## 共享网络上的更新检查

- 0.5.12 发布后，从未登录的客户端请求 GitHub 最新版 REST 接口，收到 HTTP 403，响应头显示匿名配额为零。同一网络可以下载公开的 `releases/latest/download/SHA256SUMS` 和指定版本的 DMG 及签名文件。
- 新版以公开附件清单为准。自动测试覆盖版本大小比较、重复条目、架构不匹配、预发布、非法版本号、缺失签名、错误公钥和篡改的安装包。
- 在上述共享网络中，以修正后的更新模块和较早版本号查询已发布的 0.5.12。识别到正式版并直接从 GitHub 下载完整安装包，进度达到 100%，签名通过且下载内容与本地发布包完全一致。指定相同版本号时不再提示。
- 在隔离的 Mac 测试窗口内使用修正后的更新逻辑，以 AppKit 点击一次「更新并重启」。实际下载公开的 0.5.12，完成替换。确认旧进程退出后，新窗口可通过 ⌘T 打开终端。测试使用独立应用副本和配置目录。

## Mac 0.5.13 安装包

- 只读挂载 DMG，核对应用内容、版本、Apple Silicon 架构和 Applications 快捷方式。镜像校验、Ed25519 更新签名、`codesign --verify --strict --deep` 均通过。应用使用本地临时签名，未经 Apple 公证。
- 从镜像启动应用，用 ⌘T 创建三个终端，⌘W 只关闭当前终端。
- 使用 0.5.12 的临时副本和本地 0.5.13 签名安装包。更新模块拒绝截断的安装包，完整包通过挂载、应用标识、版本、架构与签名校验。在独立的桌面测试窗口中使用本地版本响应，完成一次点击下载、替换、启动新版和旧窗口退出，确认新版可打开本地终端且临时安装目录已清理。
- 在原子替换测试中模拟启动失败，验证旧版文件恢复。界面测试验证检查取消、对话框保护、下载和验签之间的状态变化，以及传输中的安装限制。

## 工作区回归

运行 `cargo test --workspace --locked -- --include-ignored`，117 项通过，无失败或跳过。格式检查、工作区所有目标和 WebAssembly 的 Clippy 检查通过。Chrome 回归测试覆盖 SSH、SFTP、终端分屏还原、会话管理和 AI 助手。

## Docker 与离线包

本次构建将 Rust 1.91.1 与 Debian bookworm-slim 固定为上版相同的镜像摘要，使用本地 Cargo 缓存按锁文件离线编译。缓存仅供构建阶段使用。

在 Apple Silicon 上运行 linux/arm64 和由 Docker Desktop 模拟的 linux/amd64 容器。两个平台均使用独立的临时数据卷。

- 分别启动两个平台的镜像，通过 Chrome 登录，检查顶部菜单横移切换和分组菜单的显示效果。新建会话，打开本地终端，右击标签后通过“复制会话”创建第二个终端。检查六个独立终端拖动分屏、逐步还原、平铺和合并时的输入去向，并验证关闭后输入、Tab 补全和命令执行。
- 检查两个离线包的 OCI 平台、配置、各层校验值以及单架构包与多架构包中 amd64 清单的一致性。

| 镜像 | 摘要 |
| --- | --- |
| qinwenxiang/winshaw:0.5.13 | sha256:a9e95125b88adbcb5125560175b6d37a406213eaafb8e1c3528ab195771265ed |
| linux/amd64 | sha256:9bb32fa8c5390d9f731b9ee05bed71ca0dde7b0de2cff26fd205f7eeda742861 |
| linux/arm64 | sha256:bd5d707bb144fa9bd7545e5f76bade257733d05bcfb7db3a9f48b3324b007eae |

## 发布文件

| 文件 | SHA-256 |
| --- | --- |
| winshaw-0.5.13-arm64.dmg | bd03d23d191ebc642fa9816db5fb0d5110179bbc1df01c6fae0ee8d98cf47d96 |
| winshaw-0.5.13-arm64.dmg.sig | a868d49607f12cadd58687a026cd81e3b34ffad0ffc960730407ea617ad728f9 |
| winshaw-web-0.5.13-linux-amd64-arm64.tar.gz | 9e9a4ab4d7f7fd8fa7a0d76facf95f98150e9ce0803326a0975e1a5dd2f63f0f |
| winshaw-web-0.5.13-linux-amd64.tar.gz | 1d2e248d24e348402306182133df8ab7148cec3ad3ea6662d4d520dede56cd9d |
