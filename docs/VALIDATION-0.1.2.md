# winshaw 0.1.2 — 目录颜色可读性修复

日期：2026-10-27，Asia/Shanghai。基线为 0.1.1（86a5757），分支为 `codex/fix-terminal-contrast`。

## 原因与变更

用户反馈 `ls` 中部分目录看不清，尤其是 `chmod 777` 后的目录。截图与 GNU 常见的 other-writable 目录蓝字绿底（`34;42`）配色一致；未连接用户服务器确认其具体 `LS_COLORS`。

原终端未设置 xterm 的 `minimumContrastRatio`，默认值为 1，低对比度颜色直接显示。现设置为 4.5，由渲染器按每个单元格背景调整前景色，保留背景分类、远端权限与原始 ANSI 输出。采用 [xterm 的公开选项](https://xtermjs.org/docs/api/terminal/interfaces/iterminaloptions/#minimumcontrastratio)；暗淡文字目标减半，部分块、框线和装饰字形不调整。

## 复现与结果

新增 `pnpm test:contrast`，通过真实 loopback SSH 会话回传 ANSI、256 色和 RGB 样本，在 Electron 中读取实际渲染的 DOM 颜色，独立计算 WCAG 亮度与对比度。修复前测试在蓝字绿底目录名处失败，实测 1.465:1；修复后与最终应用包均通过。

| 样本 | 修复后的文字对比度 |
| --- | --- |
| 蓝字绿底 `ow_777` | 4.990:1 |
| 黑字绿底 `tmp_sticky` | 8.957:1，前景色保持原值 |
| 256 色低对比度目录 | 4.714:1 |
| RGB 低对比度目录 | 4.552:1 |
| 普通蓝色目录 | 5.279:1，前景色保持原值 |
| 重置后的普通文字 | 10.639:1，前景色保持原值 |

浅色与深色外框主题结果相同。断言所有样本背景保持原值，日志包含原始 ANSI 序列；不依赖截图像素或修改服务器配置。人工检查了 `artifacts/winshaw-terminal-contrast-light.png` 和深色截图，最终截图来自 0.1.2 应用包。

## 验证

- `pnpm typecheck`：通过。
- `pnpm test`：50 项通过，0 失败、0 跳过。
- `pnpm package:mac`：生产构建成功，生成 `release/0.1.2/mac-arm64/winshaw.app`，严格签名校验通过，Info.plist 版本为 0.1.2。
- 指向最终应用包的 `pnpm test:contrast`：通过。
- 指向最终应用包的 `pnpm smoke`：通过。覆盖真实键盘 SSH 输入、多标签、分屏、搜索、广播、片段、会话持久化、SFTP 上传/编辑/下载内容一致、主题与正常退出重启。
- `pnpm package:dmg` 与镜像校验：通过，生成 `release/winshaw-0.1.2-arm64.dmg`。

最终包内测试设置 `WINSHAW_APP=/Users/wenxiang.qin/Winshaw/release/0.1.2/mac-arm64/winshaw.app/Contents/MacOS/winshaw`。测试使用临时 loopback 服务、临时密钥和独立 profile，不使用已有会话或生产凭据。

独立审查未发现生产代码问题，指出测试的 15 秒轮询短于 SSH 的 30 秒连接超时，以及进程被信号终止时清理可能等待已发生的事件。已将轮询延长至 35 秒、保留即时错误检测，并增加 signalCode 检查和 5 秒有界清理。审查复核通过；最终包测试使用修正后的脚本。

Vite 仍报告既有的单个 JS chunk 体积建议；系统提示 `hdiutil create` 的语法已弃用，但构建和镜像校验均成功。应用仍为 Apple Silicon 本地 ad-hoc 签名测试包，其他版本边界见 README。旧进程未被中断，新版本使用独立输出目录；用户完全退出旧版后再打开新版即可加载修复。
