# winshaw 0.3.0 — SSH Key 保存、引用与导入导出

日期：2026-10-28，Asia/Shanghai。基线 `584c52c`，分支 `codex/saved-ssh-keys`。

## 行为与数据

工具栏和“应用菜单 → 工具”新增“SSH Key 管理”。支持输入本机路径、浏览文件或粘贴单个 OpenSSH / PEM 私钥，验证后保存加密副本；加密私钥的验证口令仅在明确勾选时保存。列表仅展示名称、算法、SHA256 指纹和口令状态。名称变更保留 ID，被持久化会话引用时禁止删除，未引用的 Key 可确认删除。

会话保留文件路径认证，新增“私钥来源 → 已保存 Key”。多个会话可复用一把 Key，原文件移走后仍使用保存的副本。主连接和单级跳板分别解析自己的 Key 和口令；保存 Key 模式忽略旧的每会话口令，不再额外保存一份会话凭据。有口令但未保存口令时，通过主进程原生窗口按会话单独解锁。

独立 `ssh-keys.json` 的私钥和可选口令经 Electron safeStorage 加密，不做明文降级。公共列表、bootstrap、事件及会话配置不返回私钥材料或口令，连接和导出才解密。初始化失败由 Key 库独立报告，旧密码/文件路径 SSH 与 AI 的初始化不依赖它。失效引用或解密失败不回退到其他 Key、路径或 agent。

导出以原生保存窗口写出原始私钥文本，保留导入时格式和原有口令保护，不附带另存的口令。原来无口令的私钥导出仍无口令；文件以 `0600` 原子写入，覆盖旧 `0644` 文件后同样为 `0600`，取消不写文件。会话 JSON 只含配置与引用，导入时清除保存 Key 的 ID 并提醒重新选择，不按名称自动匹配。

## 已有验证证据

- 最终边界修正后，`pnpm test` 120/120 通过，类型检查通过；包括 Key 库加密/验证/写盘失败保留、原始内容导出、覆盖权限及路径别名保护、Store 引用迁移、真实 loopback SSH 独立主机/跳板凭据与取消。
- 原生解锁口令上限由 `<65536` 统一为 `<=65536`。提取原逻辑后新增精确边界测试先失败，修正后安全边界测试 4/4 通过；拒绝超限、非字符串和答案数量不符，保留 sender/main-frame 校验与取消分支。
- 源码 Electron 的首轮 `test:keys` 通过：文件/粘贴导入、native safeStorage、重启且移走原文件后实际 SSH 登录、两个会话共享引用、改名、引用删除保护、原始字节与 `0600` 导出/取消、原生口令询问/取消、保存口令登录时忽略旧会话凭据、公开接口/配置/会话导出无私钥明文。
- 源码 `test:key-path`、`test:groups`、`test:chrome` 通过。
- 修正后的 `pnpm package:mac` 完成，arm64 应用生产构建通过；Info.plist 版本为 `0.3.0`，`codesign --verify --deep --strict` 通过。
- 最终 `.app` 的增强 `test:keys` 通过：独立跳板/目标机的两个原生口令提示、通过 UI 删除未引用 Key、损坏 Key 库时旧密码与路径登录和真实 loopback HTTP AI 仍可使用，公共事件不泄露私钥材料或口令。浅色与 1060×700 最小窗口深色截图均已目视检查，操作按钮和内容可读可达。
- 最终 `.app` 的 `test:shortcuts`、`test:font`、默认完整 `test:ai` 和 `smoke` 均以退出码 0 通过。覆盖 CmdW/ShiftCmdW、Dock 重新打开与 CmdQ，10–28px 字号及持久化，原生加密 AI API Key 与回答反射保护，终端 I/O、多标签/分屏/广播/搜索，SFTP 上传下载与编辑内容一致，以及正常退出重启。AI 使用真实 loopback HTTP 服务，未使用外部服务商。
- 三个分区独立审查与整合审查已通过，无确认的 P1/P2。整合审查提出原生口令上限不一致的 P3，已修正；限定复审为 Spec PASS / Quality APPROVED，独立安全测试 4/4 通过，浅色与最小窗口深色截图也经独立检查。

## 最终安装包验证

- 最终全量测试为 120 通过、0 失败、0 跳过；类型检查与 `git diff --check` 通过。
- `pnpm package:dmg` 和 `hdiutil verify` 通过，镜像为 137638349 字节。交付到原工作区的副本 SHA-256 与当前构建一致。现有 Vite 体积建议及 hdiutil 弃用提示未影响构建或校验。
- 只读挂载最终 DMG 后，内含应用的严格签名校验通过；主程序、app.asar 和 Info.plist 与已测试应用的 SHA-256 一致，Applications 链接存在。

包内测试均设置 `WINSHAW_APP=.../release/0.3.0/mac-arm64/winshaw.app/Contents/MacOS/winshaw`。原工作区旧版应用和 0.2.1 镜像保留。

测试使用独立临时 profile、临时 Key 与绑定 loopback 的 SSH/SFTP/HTTP 服务，不使用生产服务器、业务 Key 或真实模型 API Key。真实企业认证策略、生产签名下的 Keychain 升级和真实 AI 服务商仍需兼容验收。

## 限制与产物

- 支持单个 OpenSSH / PEM 私钥，最大 1 MiB；最多 500 条，库文件最大 64 MiB。名称为去除首尾空白后的 1–120 字符且不得含控制字符，口令最多 65536 字符。拒绝公钥、错误口令、多 Key 和超限材料；OpenSSH envelope 仅单 Key，bcrypt rounds 接受 1–1024，不改写原参数。
- 本轮不增加 Key 生成、公钥部署、批量归档或云端同步。会话 JSON 与私钥需分别迁移。
- 应用：`release/0.3.0/mac-arm64/winshaw.app`；安装镜像：`release/winshaw-0.3.0-arm64.dmg`。
- 镜像 SHA-256：`12eb37962a0c358793410cbb46b4511f27142ee83630d5b5108ec8c2ae554e83`。
- Apple Silicon、macOS 13+ 本地测试版本；未做 Developer ID 签名/公证，未验证 Intel 包和所有最低系统版本。

## 发布核对

2026-10-28 已发布 [GitHub Releases v0.3.0](https://github.com/shacklescn/winshaw/releases/tag/v0.3.0)，设为最新正式版本。标签对应源码提交 `83f5d605901c056ad28d37ffd7a69abdf551b2d9`；此后的文档提交只补充发布证据，不改变包内代码。

发布前上传草稿并核对两个附件，发布后再次读取 GitHub API：镜像 137638349 字节，SHA-256 为上述值；`SHA256SUMS` 为90字节，SHA-256 为 `33ba4fa50c61c1cf051b7b176879960319fe1d16ed6128508b7487ada9b938a3`。均处于 uploaded 状态，GitHub 计算的 digest 与本地一致。旧版 v0.2.1 及安装包保留。
