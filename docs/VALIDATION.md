# winshaw 0.1.0 · R1 验证记录

最终验证日期：2026-10-26（Asia/Shanghai）。环境：本机 Apple Silicon arm64，macOS 27.0.0，Node 24.22.1，pnpm 11.25.0，Electron 45.0.0。验证不是对所有远程服务器或最低 macOS 版本的兼容性认证。

## 最终结果

| 检查 | 结果 |
| --- | --- |
| `pnpm test` | 50 项通过，0 失败、0 跳过 |
| `pnpm typecheck` | 退出码 0 |
| `pnpm package:mac` | 生产前端、主进程和 arm64 `.app` 构建成功 |
| `pnpm test:ui` | 真实 Electron + 两个 loopback SFTP 服务的界面回归通过，0 renderer exception |
| `WINSHAW_APP=…/release/mac-arm64/winshaw.app/Contents/MacOS/winshaw pnpm smoke` | 从最终应用包启动的完整流程通过，退出码 0 |
| `codesign --verify --deep --strict release/mac-arm64/winshaw.app` | 通过 |
| `codesign -dv --verbose=2 …/winshaw.app` | Identifier `com.winshaw.desktop`；Signature `adhoc`；TeamIdentifier 未设置 |
| Mach-O 架构与 Info.plist | arm64；版本 0.1.0；LSMinimumSystemVersion 13.0 |
| `pnpm package:dmg` | 生成 `release/winshaw-0.1.0-arm64.dmg` |
| `hdiutil verify release/winshaw-0.1.0-arm64.dmg` | 镜像校验 VALID；SHA256 记录在 `release/SHA256SUMS` |

生产构建包含约 672 kB 的 JS 资源（含 xterm.js），Vite 提示超过默认 500 kB chunk 建议阈值；这是体积建议，构建退出码为 0，应用在本地加载这些资源。

## 协议与数据完整性

测试服务仅绑定 loopback，密钥和文件目录临时生成。未使用用户生产服务器地址、已有应用配置或真实账号密码。

- 密码、加密 RSA/Ed25519/ECDSA 私钥、真实临时 ssh-agent、keyboard-interactive 的 echo 属性。
- 主机指纹在发送认证资料前被拒绝；同 host:port 的密钥变化被阻止；等待确认时断开连接能够清理。
- 单级跳板使用独立认证和指纹；凭据以每次连接参数传递；拒绝循环和多级跳板。
- 本地/远程转发验证实际字节，断开后端口可以重新绑定。
- 终端 UTF-8、resize、受限日志缓冲和 shell `exit` 后保留 SFTP transport。
- 本地和 SFTP 递归上传下载、空目录、中文和空格文件名、二进制内容完全一致；符号链接不会被递归跟随。
- 默认跳过、明确覆盖、自动改名、两项并发、暂停续传、取消、源变化、部分目标被外部修改、断线和手动重试到新连接。
- 同服务器的多个 SSH 标签根据已验证主机身份共享目标路径锁；相同路径和目录重叠不会并行写入。
- 远程文本大小、UTF-8/二进制限制、元信息冲突和临时文件保存。
- 会话导入原子性、ID 重分配、跳板关系、字段校验、不执行不支持的 SSH config 指令，以及导出和持久配置中无明文凭据。
- 特权 IPC 的精确可信页面校验，以及服务端认证提示的 HTML 转义。

## 桌面交互

最终包内 smoke 从 `.app/Contents/MacOS/winshaw` 启动，而非仅打开开发页面，验证了：

1. 中文会话表单创建、连接、首次主机信任流程、会话落盘和重启后恢复。
2. 真实键盘输入通过 preload/IPC 到 SSH shell，再导出日志核对回显。
3. 两个连接标签、两个终端分屏、显式选择两个广播目标并分别核对回显。
4. 命令片段保存、终端搜索、关闭额外标签、主题切换。
5. SFTP 上传、远程编辑、下载，通过测试服务外部的文件系统读操作核对实际字节。
6. 已结束任务清理后界面行消失，正常退出和再次启动，没有 renderer exception。

界面回归额外使用真实 SFTP 结果和测试期间的 IPC 延迟门控制返回顺序，验证：

- 服务器与路径切换时旧列表不能被选中或用于删除/改名/chmod/下载；父级传输按钮也不能使用旧选择。
- 后到的旧请求不会覆盖新服务器列表；历史路径不跨主机泄漏。
- 本地源/目标路径在加载期间也受身份校验，失败的目录可以重新导航恢复。
- 已打开的改名、传输和编辑窗口保持原主机绑定并显示目标，不随标签切换改写目的端。
- 后端移除任务事件和界面“清除已结束”均同步更新队列。

测试自动处理临时主机的原生确认对话框；生产程序没有跳过主机校验的测试开关。认证和指纹的安全决策另有真实协议测试覆盖。

截图保存在 `artifacts/`：`winshaw-empty.png`、`winshaw-terminal.png`、`winshaw-split.png`、`winshaw-files.png`、`winshaw-light.png`。已检查空态、分屏与文件工作区的实际渲染。

## 审查与测试工具修正

独立代码审查发现并复核了文件目标并发写入、外部部分文件被错误认领、重连绑定、共享跳板凭据、跨连接列表错用和任务移除同步等问题。最终审查结论为 reviewed R1 scope approved，记录见 [final-review.md](superpowers/plans/final-review.md)。

曾有包内 smoke 提前读上传文件导致 ENOENT/空内容。进一步诊断确认当前 Playwright 的 `waitForFunction(async predicate)` 会把 Promise 本身当成成功条件。加入 250 ms 服务端延迟可稳定复现；改为在 Node 中显式 await 条件后，同一应用完成并得到正确字节。延迟上传探针通过 10/10 次；两个脚本已全面替换相关异步等待，并新增 2 项等待器回归。最终上表结果均来自修正后的等待逻辑。详情见 [package-diagnosis.md](superpowers/plans/package-diagnosis.md)。

## 尚未验证或不在本次交付范围

- Intel 包、所有 macOS 13+ 版本、用户真实企业服务器、硬件密钥/GSSAPI 等高级认证。
- Developer ID 签名和 Apple 公证。当前签名仅保证本地包完整性，不代表可无提示公开分发。
- 生产签名升级后的 Keychain 权限体验，以及各系统上的 Finder 手工拖入行为。
- FTP/FTPS、目录同步、后台调度、脚本、串口、RDP 等后续阶段能力。
- SFTP-only 禁止交互式 shell 的账号；当前连接会请求 shell。
- 同大小且保持 mtime 的外部改动无法由元信息检查识别；服务端没有通用 compare-and-swap，不能保证与外部并发写者完全互斥。

完整版本边界见 [FEATURES.md](FEATURES.md) 与 [README](../README.md)。
