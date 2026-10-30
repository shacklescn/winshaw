# Terminal geometry and session navigation fixes

**Goal:** 修复长prompt输入末尾“- ”时覆盖行首/光标错位；增大会话分组字号、允许所有会话收起、顶部终端标签拖拽排序。
**Spec:** 用户2026-10-30截图与补充，错位在新连接和调整字号/窗口后都出现；左右拖动明确指顶部标签排序。
**Architecture:** SSHService按连接保留期望与已应用PTY尺寸，初始pty和shell返回后应用最新值；renderer ready补fit。真实Bash/Readline回归核对PTY与xterm宽度。侧栏本地顶层折叠；App内存token拖放只调整连接列表顺序，不重建终端。
**Tech:** 现有Electron/React/ssh2，无产品依赖变化，0.4.1。真实PTY测试使用本机Python标准库，不是打包运行依赖。

## Constraints

- connecting期间尺寸不能丢；PTY请求后至shell返回之间的更改需补发，非法/已结束连接尺寸忽略，重复相同尺寸不重发。
- 不改用户“-”或空格，不过滤shell控制序列，不修改远端PS1、stty配置。若实际Readline问题还有其他原因，以复现实测继续排查。
- ready补fit不抢占现有对话框焦点；隐藏tab、字号、最大化、分屏尺寸按现有布局实际测量。
- 分组14px左右，所有会话button aria-expanded，折叠保持搜索/筛选/组内展开状态，侧栏关闭重开仍保留。
- 标签拖动只用本窗口token，外部伪造/已关闭源或目标拒绝；排序不切换active/focus、不关闭连接，重连继续占原位置。
- 只使用临时loopback服务与测试输入，不执行截图中的解压命令或修改生产服务器。

## Tasks

- [x] Root: 真实SSH geometry 3项RED→GREEN、pending/applied尺寸、readyfit；原143测试回归。
- [x] Readline worker: 独立真PTY Bash helper+Electron脚本，旧包RED与新包GREEN、长prompt末尾“- ”/缩放/布局验证。
- [x] Sidebar worker: root折叠与字号、旧包RED→新包GREEN，仅Sidebar/newCSS/newscript。
- [x] Root: 标签拖拽排序与真实Electron RED→GREEN，保持连接、缓冲、分屏。
- [ ] 独立审查、完整检查/最终包验证、DMG/签名/校验；文档及按既有授权发布源码和0.4.1安装包，保留0.4.0。

基线712cc39，复用已有隔离工作树，分支codex/terminal-geometry。Root持有main/ssh、Terminals、App、shared fixture callbacks、geometry unit、tab脚本/package/docs；两worker分别仅新readline helper/script与Sidebar/CSS/script，无共享编辑。
