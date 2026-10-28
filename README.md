# winshaw

macOS 上的 SSH 终端、SFTP 文件工作区与 AI 助手。当前版本为 **0.2.1 · Mac 清爽**，采用清晰的会话栏、多标签工作区和可收起的右侧 AI 面板，保留 winshaw 自定义图标。

## 运行

- 下载：[GitHub Releases 安装包](https://github.com/shacklescn/winshaw/releases/latest)。
- 系统：macOS 13 或以上，Apple Silicon（M 系列）。当前在本机 arm64 系统构建和验证；尚未在所有最低版本系统上实测。
- 应用：`release/0.2.1/mac-arm64/winshaw.app`。
- 安装镜像：`release/winshaw-0.2.1-arm64.dmg`；打开后将 winshaw 拖到 Applications。
- 不需要另外安装 Node.js、Python 或 Xcode 即可运行打包应用。
- 将应用复制到“应用程序”目录后打开。当前采用本地 ad-hoc 签名，未做 Apple Developer ID 签名与公证，属于本地测试版本。

创建 SSH 会话，填写主机、端口、用户名和认证方式。首次连接先核对服务器 SHA256 主机指纹。连接后可在“终端”和“文件”间切换；文件工作区左侧为本地、右侧为远端。

传输前选择重名策略：默认跳过；也可以明确选择自动重命名或覆盖。队列支持暂停、继续、取消和重试。断线后重新连接同一会话、主机、端口和用户，失败任务会绑定到新连接，由你手动重试。

## 当前能力

- 会话分组、收藏、搜索、最近连接、复制、JSON 导入导出、基础 OpenSSH 配置导入。
- SSH 密码、加密私钥、agent 与交互认证；主机指纹确认与变更阻断；单级跳板；本地与远程 TCP 转发。
- 保持缓冲的多标签终端、双终端分屏、搜索、主题和字号、日志导出、多行输入、显式广播目标、命令片段。
- SFTP 双栏浏览、路径收藏、筛选排序、隐藏文件、上传下载与递归目录、进度、两项并发、受校验的续传。
- 文件夹创建、改名、删除确认、权限修改、2 MiB 以内 UTF-8 远程文本编辑与保存冲突检查。
- AI 命令建议、报错解释和日志分析；主动附加可编辑终端片段，复制回答或放入命令草稿，再选择目标发送。

完整实现与验证范围见 [功能清单](docs/FEATURES.md)，分组交互见 [0.2.1 验证记录](docs/VALIDATION-0.2.1.md)，UI、AI 与包内验证见 [0.2.0 验证记录](docs/VALIDATION-0.2.0.md)，字号快捷键见 [0.1.4 验证记录](docs/VALIDATION-0.1.4.md)，Mac 关闭操作与私钥路径见 [0.1.3 验证记录](docs/VALIDATION-0.1.3.md)，目录颜色见 [0.1.2 验证记录](docs/VALIDATION-0.1.2.md)。

### 0.2.1 分组选择与右键菜单

新建或编辑 SSH 会话时，点击“分组”输入框或右侧箭头即可展开全部分组，不受当前文字、侧栏搜索或收藏筛选限制；也可以直接输入新名称。支持方向键和 Enter 选择，Escape 先关闭下拉，中文输入法确认不触发选择。

在左侧会话树空白处右键，可新建会话、新建目录（分组）、导入会话或展开/收起全部分组。在分组标题上右键可在该组内新建会话、重命名或删除分组。删除分组需要确认，对应会话会移到“未分组”，配置和凭据保留。

分组是本机的单层会话目录；空分组可独立保存，重启和 JSON 导入导出均保留。名称最多 120 字，不能包含控制字符；重名创建会提示处理。隐藏再打开侧栏会保留本次搜索、筛选和折叠状态。

### 0.2.0 Mac 清爽与 AI 助手

标题栏集中快速连接、主题、侧栏和 AI 开关；原七组应用命令收进工作区的“应用菜单”。会话栏、标签、表单与文件工作区统一字号、留白和深浅主题。窄窗口下，AI 面板覆盖右侧区域，可从面板顶部关闭；终端缓冲和连接始终保留。

点击右上角“AI 助手”→首次显示的“配置模型”，或面板右上角齿轮“模型设置”，填写服务商提供的基础地址（Base URL）、模型 ID，以及按服务要求填写 API Key。客户端向基础地址追加 `/chat/completions`，使用兼容 Chat Completions 的非流式文本接口。配置默认地址为 `https://api.openai.com/v1`，模型名称由你填写。远程地址仅接受 HTTPS；本机回环地址可用 HTTP。

本地 Ollama 选择“Ollama（本地）”，默认地址为 `http://127.0.0.1:11434/v1`，填写本机已安装模型名称。模型运行与服务准备好后再提问；Ollama 模式不发送 API Key。

AI 只提交你输入的问题和主动附加、预览后的上下文。可附加选区或最近输出，编辑后再提交；切换目标、取消或关闭面板会停止当前请求。shell 命令可放入组合输入，先检查内容，再明确选择发送目标；以前的广播选择会清空。问题上限 4,000、上下文 12,000、回答 32,000 字符，等待上限 90 秒。对话与上下文在本次界面内存中使用。

本轮验证使用临时 HTTP 模型服务和真实 loopback SSH/SFTP；真实服务商和具体模型仍需使用你自己的配置验证。

### 0.1.4 终端字号快捷键

终端获得焦点时，`⌘+` 或 `⌘=` 增大字号，`⌘−` 减小字号，每次调整 1px，范围为 10–28px。连续按键逐级调整并保存设置，调整后重新计算终端行列数；窗口外框不随之缩放。普通文本输入框和对话框继续使用各自的编辑行为。

### 0.1.3 macOS 关闭操作与私钥路径

- `⌘W` 关闭当前对话框或当前标签。终端分屏时关闭正在操作的那一侧，保留其他连接；关闭最后一个标签后回到开始页。
- `⇧⌘W` 或红色窗口按钮关闭窗口；macOS 上应用保留在后台，点击 Dock 图标重新打开窗口。`⌘Q` 退出整个应用。
- 关闭标签保留传输确认；远程编辑器保留未保存提示。Mac 上 `Ctrl+F/N/K` 继续传给 shell，应用快捷键使用 Command。
- 私钥认证可手动填写本机绝对路径，例如 `/Users/yourname/.ssh/id_ed25519`，也可点击右侧文件夹按钮从本地选择；路径随会话保存。

### 0.1.2 目录颜色可读性修复

终端启用 4.5:1 最低文字对比度调整，改善 `ls` 中蓝字绿底等低对比度目录名，尤其是 `chmod 777` 后常见的目录背景标记。调整作用于显示的文字颜色，保留远端背景色、原始 ANSI 输出和日志。普通文字的调整遵循 xterm 的规则；暗淡文字和部分装饰字形沿用其特殊处理。

### 0.1.1 界面调整

采用 Xshell 8 风格的菜单栏、密集工具栏、单行地址栏、左侧会话管理器和矩形标签页。两种外框主题均使用深灰终端与绿色光标；新配置默认浅色，已有主题偏好继续保留。

地址栏支持已保存会话名称，以及 `ssh://user@host:port` 或 `user@host:port`。新地址会预填现有连接表单，确认后连接。快速命令条先载入编辑区，仍需选择目标并明确发送。

新构建按版本保存于 `release/<版本>/`。正在运行旧版时，退出旧版后再打开新版应用；保存的会话与凭据仍使用原配置目录。

## 配置与凭据

配置默认位于 `~/Library/Application Support/winshaw/`：

- `state.json`：会话、独立分组目录、命令片段、书签和外观设置；不写入密码或私钥内容。
- `secrets.json`：仅在选择保存凭据后写入，使用 Electron safeStorage 调用 macOS 的安全存储机制加密。
- `hosts.json`：已确认的主机指纹。
- `ai.json`：AI 服务地址、模型名和经过 safeStorage 加密的 API Key；接口只返回是否已保存密钥。更换服务地址或类型时，需明确替换或移除已保存密钥。

安全存储不可用时不会改用明文，也不会覆盖原加密密钥。若已有密钥无法解密，界面会提示重新保存密钥；Mac 锁定或出现系统钥匙串授权时，需要先在系统中完成解锁或授权。

密码默认只用于当前连接。私钥在主进程从你选择的路径读取。会话导出不会导出保存的密码、私钥口令或私钥内容。终端日志包含远端输出，导出前请留意其中的业务信息。

## 开发与构建

开发需要 Node.js 24、pnpm 11 和 macOS。依赖使用锁文件固定。

集成测试使用 macOS 自带的 `ssh-keygen`、`ssh-agent` 和 `ssh-add`，测试密钥仅用于本机 loopback 服务；打包应用不需要安装这些开发依赖。

```sh
pnpm install --frozen-lockfile
pnpm setup:electron
pnpm dev
```

Electron 45 的运行时通过 `pnpm setup:electron` 单独下载。若 GitHub 下载不可达，可以设置 Electron 下载镜像，安装器仍按 Electron 包内的校验和验证运行时：

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm setup:electron
```

```sh
pnpm test
pnpm typecheck
pnpm build
pnpm smoke
pnpm test:ui
pnpm test:chrome
pnpm test:groups
pnpm test:contrast
pnpm test:shortcuts
pnpm test:key-path
pnpm test:font
pnpm test:ai
pnpm package:mac
pnpm package:dmg
```

`pnpm test:ai` 默认包含原生加密密钥与回答反射检查，需要可访问系统钥匙串。`WINSHAW_AI_TEST_NO_KEY=1 pnpm test:ai` 仅验证不保存密钥的 AI 工作流，会明确报告未运行这两项检查，不能替代完整测试。

`pnpm package:mac` 优先复用本机已安装的 arm64 Electron 运行时，生成应用并做本地 ad-hoc 签名和严格校验。`pnpm package:intel` 提供 Intel 构建入口；当前未交付或验证 Intel 包。

修改品牌图标后可在 macOS 上运行 `swift scripts/icon.swift` 与 `iconutil -c icns build/icon.iconset -o build/icon.icns` 重新生成图标。

## 明确的版本边界

- R1 以 SSH2 + SFTP 为主。FTP/FTPS、目录同步、定时任务、脚本/触发器、串口、Telnet、RDP 等仍在后续阶段，当前不宣称与 Windows 产品全部功能等价。
- OpenSSH 导入支持字面 Host、HostName、User、Port、IdentityFile 与 ServerAliveInterval；不执行 Include、Match、ProxyCommand 等指令，导入时会报告差异。
- 当前连接同时请求交互式 shell；仅允许 SFTP、拒绝 shell 的受限账户尚不支持。
- 队列和运行中的连接不会在应用退出后恢复；未完成的部分文件可能留在目标目录。重启后不盲目使用这些部分文件续传。
- 续传和远程编辑以大小和修改时间检查变化；无法识别保持相同大小与时间的外部修改，也无法提供服务端原子比较并替换。
- 递归传输不跟随符号链接，特殊设备、socket 和 FIFO 不作为普通文件传输。新传输文件默认权限为 0600，权限可另行修改。
- 当前没有使用你的生产服务器或真实凭据测试。验证使用绑定 loopback 的临时 SSH/SFTP 服务；真实企业服务器的算法、认证策略和网络条件仍需实际兼容性验收。

winshaw 为独立实现，不是 NetSarang 官方 macOS 移植。品牌图标、界面和实现可在当前源代码中继续自定义。
