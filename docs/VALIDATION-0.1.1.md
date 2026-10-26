# winshaw 0.1.1 — Xshell 8 风格 UI 验证

日期：2026-10-27，Asia/Shanghai。变更基线为 0.1.0（df3dda1），工作分支为 `feat/xshell8-ui`。

## 界面变更

按用户“UI 仿照 Xshell 8”的要求，参考[官方浅色截图](https://www.xshell.com/assets/en/xs_banner.png)与[官方深色截图](https://www.xshell.com/assets/en/xs_colors.png)，采用紧凑的菜单、图标工具栏、地址栏、225px 会话管理器、树形连接线、矩形标签页、蓝色选中状态、深灰终端和绿色光标。保留 winshaw 名称、自定义标记与 macOS 原生窗口按钮，没有把官方商标或截图作为应用资产。

菜单调用现有功能；地址栏匹配已有会话，或预填 SSH 表单后由用户确认连接。快速命令条只载入编辑区，不自动发送。新配置默认浅色，已有深浅主题偏好继续保留。构建按版本输出，以保留可能仍在使用的旧应用包。

## 最终验证结果

| 检查 | 结果 |
| --- | --- |
| `pnpm test` | 50 项通过，0 失败、0 跳过 |
| `pnpm typecheck` | 退出码 0 |
| `pnpm package:mac` | 生产构建成功，生成 `release/0.1.1/mac-arm64/winshaw.app` |
| 指向最终 `.app` 的 `pnpm test:chrome` | 通过，退出码 0 |
| 指向最终 `.app` 的 `pnpm smoke` | 通过，退出码 0 |
| `pnpm test:ui` | 真实 Electron/SFTP 界面回归通过，退出码 0 |
| `codesign --verify --deep --strict …/winshaw.app` | 通过，本地 ad-hoc 签名 |
| Info.plist | CFBundleShortVersionString 为 0.1.1 |
| `pnpm package:dmg` 与 `hdiutil verify` | 生成并验证 `release/winshaw-0.1.1-arm64.dmg` |
| 在 release 目录执行 `shasum -a 256 -c SHA256SUMS` | OK |
| `git diff --check` | 通过 |

最终包内测试使用：

```sh
WINSHAW_APP=/Users/wenxiang.qin/Winshaw/release/0.1.1/mac-arm64/winshaw.app/Contents/MacOS/winshaw pnpm test:chrome
WINSHAW_APP=/Users/wenxiang.qin/Winshaw/release/0.1.1/mac-arm64/winshaw.app/Contents/MacOS/winshaw pnpm smoke
```

## 实际交互覆盖

- 七个应用菜单、帮助/新建会话入口、键盘导航、Escape 焦点恢复和菜单外点击关闭。
- 会话管理器收起/展开后 SSH 连接继续存在；1060×700 最小窗口中检查了工具栏、文件面板与组合输入，无阻塞性裁切。
- `user@host:port` 预填主机、用户名和端口；保存的会话名称进入原有认证流程。
- 快速命令载入 `uptime` 后不会发给服务器；编辑后关闭重开、文件/终端切换、再次选择片段均不会恢复已过时命令。
- 原有真实键盘 SSH 往返、多标签、分屏、显式双目标广播、命令片段保存、终端搜索、日志、SFTP 上传/编辑/下载内容一致、任务清理、主题和正常退出/重启。
- 原有跨主机/路径加载隔离、过期列表拒绝、目标上下文固定、编辑器绑定、传输移除事件均通过现有回归。

测试使用 loopback 临时 SSH/SFTP 服务、临时密钥和独立 profile，不使用生产账号或已有会话的凭据。测试自动处理临时主机的原生信任对话框。原有协议层、安全与传输边界仍见 [R1 验证记录](VALIDATION.md)。

## 审查与视觉 QA

独立审查发现一个 P2：持久保留的快速命令载入请求会在组合输入重新挂载时恢复旧命令。修复为身份校验的一次性消费回调，并保留初次挂载的同步预填。审查者实际验证关闭/重开、文件/终端切换以及重复载入后批准本次 UI 范围。详情见 [审查记录](superpowers/plans/xshell8-ui-review.md)。

已检查 `artifacts/winshaw-xshell8-light.png`、`artifacts/winshaw-xshell8-dark.png`，以及审查中的最小窗口截图。最终前两张截图来自 0.1.1 应用包。原生 xterm viewport 的底部色差已修正。

Vite 的约 679 kB JS chunk 仍有体积建议提示，构建成功；当前应用本地加载资产。没有新增协议功能，也没有改变已保存凭据格式。仍为 Apple Silicon 本地测试包，未做 Developer ID 签名或 Apple 公证，Intel 与真实企业服务器兼容性范围没有扩大。
