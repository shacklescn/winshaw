# Workspace controls, drag transfer and system icons

**Goal:** 应用菜单右侧常显断开/重新连接，补齐终端字号加减和终端区域最大化/还原；双栏拖放传输；按实际远端系统显示左侧图标。
**Spec:** 用户2026-10-30请求及补充：两种缩放都要；截图文件显示正常，不修筛选，新增拖动上传下载。
**Architecture:** 沿用现有SSH、传输确认/队列、xterm字号序列。新增固定工具栏动作、保留布局状态的终端专注视图；FilesWorkspace内部token拖放；SSH成功后后台只读系统探测并保存最近识别缓存。
**Tech:** 现有Electron/React/ssh2，无依赖变化，0.4.0。

## Contracts and constraints

- 菜单右侧两个按钮始终可见，对当前文件会话或终端聚焦会话生效；断开不关闭标签，进行中传输保留确认，重新连接使用同一会话并复用当前标签，保留分屏位置且不重复连点。
- 字号10–28逐级保存，复用Cmd+/−现有序列；Ctrl+滚轮仅作用于终端，像素滚轮累计40px一步、行滚轮每次一步，不缩放整页。终端区域最大化隐藏侧栏、AI和辅助区，保留工具栏恢复入口；还原恢复之前布局，连接/缓冲不重建。
- 拖放本地→远端上传、远端→本地下载，文件/目录/多选，继续显示目标与重名策略确认；Finder拖入远端保留。外部伪造token、同侧、已失效路径/连接快照不入队。
- Session.remoteSystem?: {family:'linux'|'macos'|'windows'|'freebsd';distribution?:固定Linux白名单}；未知generic。后台exec固定只读无PTY，≤3秒/16KiB，不进入shell输入和日志、不阻塞连接。目标/跳板分别识别，晚到/过期结果不污染其他会话。成功缓存重启保留，目标host/port改变或导入时清空。
- 图标是代码内SVG，按系统/发行版区分并有名称提示。未识别不猜测，不执行远端os-release内容。
- 不修改截图中的正常筛选逻辑，不增加remote→Finder原生文件承诺拖出（本轮双栏拖放）；Finder拖入上传仍可用。

## Tasks

- [x] Backend worker: remote-system shared/parser/probe、SSH hook、Store缓存与main持久化；真实SSH与Store RED→GREEN，原连接失败隔离。
- [x] Files worker: 双栏token拖拽、目标高亮、复用确认队列，单元和真实Electron RED→GREEN。
- [x] Root: toolbar动作/字号按钮/最大化布局、SystemIcon与Sidebar展示；真实Electron RED→GREEN，最小窗口和深浅主题检查。
- [x] 独立审查、完整tests/typecheck、最终arm64相关包内回归，签名/DMG/SHA；README/验证记录，按既有授权上传源码及对应Release，保留旧版。

基线33c251e，复用附属隔离工作树，branch codex/workspace-controls。Backend持有shared/main/tests fixture，Files持有Files.tsx及新file-drag.css/helper/tests/script，root持有App/SessionSidebar/SystemIcon、workspace-controls.css、UI脚本/package/docs。共享合同冻结后并行，无同文件交叉。
