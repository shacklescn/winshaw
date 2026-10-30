# winshaw 0.4.0 — 工作区控制、双栏拖放与系统图标

日期：2026-10-30，Asia/Shanghai。基线 `33c251e`，功能源码提交 `858bcf3`，审查修正 `376ac2e`。

## 行为与范围

“应用菜单”右侧常显“断开”和“重新连接”，终端分屏按当前聚焦侧操作，文件工作区按当前文件会话操作。断开保留标签及终端缓冲，活动传输沿用确认；重新连接按需认证并复用原标签和分屏位置，连接中禁止重复触发。

终端工具栏增加字号减小/增大按钮，复用已有 10–28px 字号设置序列与 Command 快捷键。终端区域的 Control+滚轮向上增大、向下减小，像素模式累计 40px 一步、行模式每次一步；普通滚动和对话框不改变字号，整页不缩放。终端区域最大化隐藏侧栏、AI 和辅助区域，保留还原入口；还原恢复此前布局，连接及缓冲不重建。

文件工作区支持将一侧选中的文件和目录拖到对侧当前目录，本地→远端上传、远端→本地下载，多选复用原传输确认与重名策略，确认前不入队。拖动未选中的行仅使用该行。内部不透明 token 绑定源批次、连接、路径和刷新快照，拒绝同侧、失效快照、断线及外部伪造 MIME；取消拖动清除目标高亮。Finder 拖入远端保留；本轮未新增远端→Finder 原生文件拖出。原有筛选逻辑未改动。

SSH 登录后在后台执行固定只读、无 PTY 的系统探测。POSIX 与 Windows 回退共用 3 秒、16 KiB 输出预算；探测命令不进入终端输入、shell 历史和终端日志，也不执行 os-release 中的数据。探测失败不阻塞或撤销登录；目标和跳板分别识别，晚到结果不能覆盖已改变或删除的会话。

系统类型为 Linux、macOS、Windows、FreeBSD；Linux 发行版白名单为 Ubuntu、Debian、Fedora、Red Hat Enterprise Linux、CentOS、Rocky Linux、AlmaLinux、Alpine Linux、Arch Linux、openSUSE、SUSE Linux Enterprise、Kali Linux、Raspberry Pi OS。未命中发行版的 Linux 显示通用 Linux 图标；首次未知系统显示通用 SSH 图标，后续探测失败保留最近识别结果。成功缓存随会话重启保留，host/port 改变或导入时清除；图标带系统名称提示。

## 已完成的源码验证

- 完整 `pnpm test`：143 通过、0 失败、0 跳过。`pnpm typecheck` 与 `git diff --check` 通过。
- 系统识别后端新增 13 项测试经历 RED→GREEN，覆盖解析白名单、将恶意 release 内容视为数据、真实 SSH exec、Windows 回退、超时/输出上限、失败不影响连接、目标/跳板与晚到结果隔离、缓存重启/编辑/导入及写盘失败原子性。
- 内部拖放新增 5 项单元测试经历 RED→GREEN，覆盖冻结源批次、单次消费 token、外部 JSON/未知 token/同侧拒绝、路径/连接/刷新/加载状态失效及清理。
- 新增源码 Electron 回归具有旧构建 RED 证据，新构建以下四项均 GREEN。

| 命令 | 已观察结果 |
| --- | --- |
| `pnpm test:workspace` | 真实 Electron 菜单右侧常显按钮；断开保留标签、重连重新认证且复用标签；分屏只操作聚焦侧并保留另一连接及分屏；字号按钮；最大化增加终端空间、恢复先前侧栏与 AI 布局且仍能输入；1060×700 深浅主题下控件可见，无 renderer 错误 |
| `pnpm test:wheel` | 实际按下 Control 并调用鼠标滚轮改变终端字号；普通滚动不改字号；行模式支持；对话框输入排除；webContents zoom factor 不变 |
| `pnpm test:drag` | 真实 Electron dragstart/drop、多选文件及目录双向传输；确认前队列不变；真实 SFTP 二进制与递归文件字节一致；未选中行、取消后高亮清理；同侧、变更路径/刷新快照、源失联、伪造 MIME 含 Files 均拒绝，无 renderer 错误 |
| `pnpm test:systems` | 本机 SSH fixture 返回 Ubuntu、CentOS、Darwin、Win32NT、FreeBSD 的 exec 输出，侧栏显示对应图标；Windows 命令回退；重启后未重连仍显示缓存；1060×700 深浅主题，无 renderer 错误 |

桌面回归使用独立临时 profile 和本机 loopback SSH/SFTP 服务。涉及主机指纹的原生确认在 Electron dialog 边界提供测试选择，后续连接、认证、exec、SFTP 和持久化仍经过产品代码。系统图标用例通过真实 SSH 协议读取 fixture 预设输出，未在真实 Windows、macOS 或 FreeBSD 服务器上运行；这不能替代对应远端系统、企业认证策略、算法及网络条件的兼容验收。未使用生产服务器、业务凭据或外部模型密钥。

## 独立审查与最终包

独立审查未发现 P1；发现 P2 为结束分屏后控制按钮可能作用于隐藏右侧，P3 为欢迎页图标受到已有 span flex 规则影响而扩张。root 补真实 Electron 回归，先观察可见终端未断开的 RED，再统一使用可见 focus 回退到当前 active 的逻辑，修正后 GREEN；图标增加专用 flex 约束，最终截图已目视核对。审查者独立 focused 18/18 通过；后续修正由 root 以回归复验，未宣称审查者重跑最终包。

- 修正后完整143/143、0失败0跳过，类型检查和 diff 检查通过。
- `pnpm package:mac` 成功，最终 Info.plist 为0.4.0；`codesign --verify --deep --strict` 通过。
- 最终 arm64 应用的 `test:workspace`、`test:wheel`、`test:drag`、`test:systems` 全部通过。包含结束分屏后只断开当前可见终端、隐藏另一终端保持连接的修复回归，以及 AI 打开时工具栏控件仍位于工作区内的边界检查。
- 最终 arm64 应用的 `test:chrome`、`test:host-key`、`test:keys`、`test:shortcuts`、`test:font`、默认完整 `test:ai`、`smoke` 全部通过。覆盖菜单和侧栏焦点、主机指纹更换确认、原生加密私钥库、Mac关闭行为、全部10–28字号与持久化、原生加密AI密钥/回显保护、真实终端往返和SFTP上传下载编辑内容一致、正常退出重开。
- `test:ui` 源码构建回归也通过：跨主机/路径/延迟回复保护、固定目标的编辑和传输确认、错误恢复、队列清除。该脚本沿用源码启动方式，不作为包内运行结果记录。
- 包内测试均设置 `WINSHAW_APP=.../release/0.4.0/mac-arm64/winshaw.app/Contents/MacOS/winshaw`；独立临时 profile，无 renderer 错误。
- `pnpm package:dmg`、`hdiutil verify` 通过。只读挂载镜像后严格签名通过，主程序、app.asar、Info.plist 与已测试应用的 SHA-256 一致，Applications 链接存在；原工作区交付副本校验值一致。

## 产物与交付

- 应用：`release/0.4.0/mac-arm64/winshaw.app`。
- 镜像：`release/winshaw-0.4.0-arm64.dmg`，137660904字节。
- 镜像 SHA-256：`0c946483ac6b0306b7d414f32c0abd309a79947feeca11d1a370eff7a2054a58`。
- `SHA256SUMS` 为90字节，文件 SHA-256：`f71b8d85b9c0bd4285212a285e637f6f77e149b5c4d6202e74a3c1deda729a01`。

构建目标为 Apple Silicon、macOS 13+ 本地测试应用，采用本地 ad-hoc 签名；未做 Apple Developer ID 签名或公证，未交付或验证 Intel 包，未在所有最低版本系统实测。历史版本及用户配置继续保留。

## 发布核对

2026-10-30 已发布 [GitHub Releases v0.4.0](https://github.com/shacklescn/winshaw/releases/tag/v0.4.0)，设为最新正式版本。标签对应完整源码提交 `78d6ef8715f476fc6a5eaccfdaba9d41abc7f57f`，包含最终功能、审查修正和包内验证说明；之后的文档提交仅补充发布证据，不改变应用代码。

先上传草稿并核对，再发布后重新读取 GitHub API：两个附件均为 uploaded，镜像137660904字节、SHA256SUMS为90字节，GitHub计算的digest与上述本地SHA-256一致。源码标签与发布目标一致，v0.3.1及原附件保留。
