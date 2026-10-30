# winshaw 0.4.1 — 终端列宽同步与会话导航

日期：2026-10-30，Asia/Shanghai；基线712cc39。

## 原因与行为

旧版会在连接过程中收到 renderer 的实际行列数，但 shell channel 未建立时直接丢弃，随后固定请求100×30的远端PTY。真实Bash回归复现：客户端148×36，实际PTY100×30；长prompt和未执行命令末尾“- ”触发Readline重绘后覆盖提示符，光标为61,0而预期17,3。

新版按连接缓存合法的最新尺寸，创建PTY时使用缓存；PTY请求发出至shell返回之间的尺寸变化也会补发，重复相同尺寸不重发。进入ready时额外fit但不抢对话框焦点。不替换“-”或空格，不过滤远端控制序列，也不修改服务器PS1/stty配置。

新增顶部标签拖拽排序，不切换当前终端、不关闭连接，保留缓冲与分屏；外部伪造token、关闭后的旧拖动不会重新插入标签。侧栏顶层“所有会话”支持折叠和键盘操作，名称与分组字号为14px、行高34px；保留本次搜索、筛选、各组折叠和侧栏开关状态。

## 已观察的源码证据

- 基线143/143通过。新增3项真实SSH尺寸回归均在旧逻辑失败：首个PTY误为100×30、shell返回前新尺寸丢失、重复相同fit发多次window-change；修正后3/3通过。
- 完整146/146、0失败、0跳过，类型检查通过。
- 独立真实Python PTY运行本机Bash/Readline，经loopback SSH桥接。新源码11个场景全部通过：初始148×36；字号+138×34、字号−148×36；窗口116×27；最大化147×33；还原116×27；分屏双侧56×27；分屏改字号后双侧51×26；结束分屏108×26。实际PTY尺寸均与renderer IPC完全一致，长prompt和末尾“- ”完整，光标均为17,3。
- 真PTY检查未发送Enter、未执行截图中的解压命令；只输入人工构造的测试draft。使用ioctl读取实际PTY行列，保留原始SSH/PTY字节。DOM单字格的DPR量化只影响估算列数，容许±1的估计误差；实际PTY/IPC、命令网格及光标断言没有放宽。app、Python及Bash均清理退出。
- 标签排序旧构建因draggable=false出现RED，新源码实际指针拖拽GREEN：顺序改变，active和分屏保持，真实SSH仍ready、输入和关闭正常，外部/已关闭源token不能改顺序。

真实Readline回归使用本机Bash，不代表已在所有远端Shell、提示符插件或输入法上验收。未连接用户生产服务器或使用业务凭据。Python仅用于开发回归，不加入打包应用。

## 交付验证

侧栏源码与最终包真实Electron回归均通过：14px/34px、所有会话鼠标/Space/Enter折叠、搜索/收藏/组内状态保留、侧栏关开、空白与组右键、新建/导入、1060×700长分组滚动及深浅主题。

独立审查仅发现1项P2：向右拖动标签时无法到末尾。root补真实指针拖拽RED，再按原目标索引移动，右移、末尾、两标签交换GREEN；当前终端与分屏保持，伪造及过期token拒绝。审查者独立运行3项SSH尺寸回归通过，未发现其他P1/P2/P3；后续修正与最终包由root复验。

最终0.4.1 arm64应用的 test:geometry（11场景）、test:tabs、test:sidebar、test:workspace、test:font、test:wheel、test:groups、test:shortcuts、test:chrome、test:keys、默认完整test:ai、test:drag、smoke 全部exit0。涵盖实际PTY/Readline、字体/滚轮、分屏与重连、分组与菜单、原生密钥加密、AI loopback请求、真实SFTP字节、正常退出重开，无renderer错误。包内运行设置WINSHAW_APP指向release/0.4.1/mac-arm64/winshaw.app/Contents/MacOS/winshaw，临时profile独立。

生产构建成功，Info.plist版本0.4.1，codesign --verify --deep --strict通过。Apple Silicon、macOS13+本地ad-hoc签名测试包，未Developer ID签名/公证；未验证Intel和所有最低系统版本。

`pnpm package:dmg`、`hdiutil verify`通过。只读挂载DMG后严格签名通过，主程序、app.asar、Info.plist与已测试应用的SHA-256一致，Applications链接存在，原工作区交付副本一致。旧版0.4.0保留。

- 应用：`release/0.4.1/mac-arm64/winshaw.app`。
- 镜像：`release/winshaw-0.4.1-arm64.dmg`，137664885字节。
- 镜像SHA-256：`17a878fd068f62aa290721e3527f38c11e6bc97eb6bff28495b2660e108a91e5`。
- `SHA256SUMS`为90字节，文件SHA-256：`3351f15e2e38a970afa08da2ff55b379725ab8c2cf165ab8327aef7c4219444c`。

## 发布核对

2026-10-30 已发布 [GitHub Releases v0.4.1](https://github.com/shacklescn/winshaw/releases/tag/v0.4.1)，设为最新正式版本；源码标签为 `ed07595b138fe54696670d44c63a5cc399b04820`。后续文档提交仅补发布证据，不改变应用代码。

草稿上传前后及正式发布后核对：两个附件均uploaded，大小和GitHub计算的digest均与上述本地SHA-256一致，标签指向本次验证源码。v0.4.0及旧附件保留。
