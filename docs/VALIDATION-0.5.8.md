# winshaw 0.5.8 正式版验证记录

## 会话右键菜单

| 场景 | 验证结果 |
| --- | --- |
| 复制未选中的 SSH 会话 | 右击其他标签不会切换当前连接，点击“复制会话”右侧空白处后，按被点击的主机创建新标签 |
| 单个本地终端 | “属性”和“关闭其他”置灰且无法触发。点击“复制会话”打开另一个本地终端 |
| 关闭操作 | “关闭其他”保留右击的标签，即使该标签原本未选中。Mac 当前标签的“关闭”显示 ⌘W |
| 菜单外观 | Chrome 使用普通及 Retina 像素密度测试亮色本地终端、深色 SSH 终端、多个标签和左侧会话列表。检查图标、分隔线、文字对齐、整行悬停高亮和关闭后的焦点 |

## Mac 桌面端

- 使用 `hdiutil verify` 校验 Apple Silicon 安装镜像，只读挂载后核对应用版本、架构、文件内容和指向 `/Applications` 的快捷方式。`codesign --verify --deep --strict` 通过，应用采用本地临时签名，未经 Apple 公证。
- 从挂载的安装镜像启动应用，使用独立的临时用户目录和数据目录。按 ⌘T 打开两个本地标签，核对进程号不同。按 ⌘W 后在原标签再次执行命令，进程号保持不变。
- 另用同一套 release 库及桌面入口运行自动化测试窗口。使用 AppKit 右键事件打开菜单，点击“复制会话”整行右侧，核对两个终端有不同进程号。再次右击原标签，点击“关闭其他”，确认原进程继续接收输入。

## 工作区回归

执行 `cargo test --workspace --locked -- --include-ignored`，84 项测试通过，无失败或跳过。`cargo fmt --all -- --check`、工作区全部目标与 WebAssembly 界面的 Clippy 检查均通过。浏览器回归覆盖 SSH、SFTP、AI 助手、标签拖动、终端选词和补全。

## Docker 与离线包

在 Apple Silicon 上运行 linux/arm64 和由 Docker Desktop 模拟的 linux/amd64 容器。两个平台均使用独立的临时数据卷。

- 分别启动两个平台的镜像，通过 Chrome 登录并新建会话，打开本地终端，右击标签后通过“复制会话”创建第二个终端。检查多标签菜单、关闭后输入、Tab 补全和命令执行。
- 检查两个离线包的 OCI 平台、配置、各层校验值以及单架构包与多架构包中 amd64 清单的一致性。

| 镜像 | 摘要 |
| --- | --- |
| qinwenxiang/winshaw:0.5.8 | sha256:c02a988a3ead9f6476dd5271276042647f18f1ce57dc7dce7c8a709aa2ef33d9 |
| linux/amd64 | sha256:297ba6cc5715d1a34a9f10a92c5ae80e6f6cdad09056cc9b2b2256b6abcf055c |
| linux/arm64 | sha256:489d733e0b0e156a9a69fe7746cece26ab24fd3b9cf0aa8857bffa09cdb105ba |

## 发布文件

| 文件 | SHA-256 |
| --- | --- |
| winshaw-0.5.8-arm64.dmg | 2b8c4851757d44091eff8c80a3657b12ebcfd53c3a1db4bd506e1c88c19f5026 |
| winshaw-web-0.5.8-linux-amd64-arm64.tar.gz | 200385695113f70b6537cc82b1a74052fced62a5b24afd1822e0d169a2a55514 |
| winshaw-web-0.5.8-linux-amd64.tar.gz | 1660439ed464195f66dadc102d7aa54822da4b0628cc51c7e07216dcdec3b8ba |
