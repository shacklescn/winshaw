# Host key change confirmation Implementation Plan

**Goal:** 已保存的服务器指纹发生变化时，弹窗展示旧、新指纹，允许用户确认替换并继续连接。
**Architecture:** 提取现有主进程确认逻辑到 host-trust.ts，沿用 SSHService 的认证前 hostVerifier 和真实 fingerprint endpoint。指纹不变不弹窗，首次信任保持原行为；变更时默认取消，只有明确选“信任新指纹并连接”才原子更新记录并返回 true。
**Tech:** 现有 Electron/TypeScript/ssh2，无依赖变化，补丁版0.3.1。
**Spec:** 用户2026-10-29最终要求“发现指纹不一样弹窗确认”，替代之前跳过验证/密码成功自动更新建议。产品不新增策略字段或自动更新选项。

## Review focus

- 取消、关闭、异常返回均不更改旧记录，密码发送仍在指纹确认之后。
- 确认替换是独立于密码认证的明确操作；确认后即保存新指纹，密码错误仍拒绝登录。
- 指纹写盘失败保持旧内存记录并拒绝连接；并发确认导致记录变化时重新展示当前记录，避免覆盖未展示的新值。
- 首次确认、无变更、主/跳板独立校验、真实 endpoint/SFTP 保护不变。
- 只用临时loopback服务器和profile验证；旧版安装包与用户配置保留。

## Tasks

- [ ] Root: 提取原严格行为并写 RED；最小实现变更确认与原子信任写盘，GREEN全套和类型检查。
- [ ] Worker: scripts/host-key-confirmation.mjs 真实 Electron 旧界面 RED；同 host:port 重装、取消0auth且保留、确认连接/替换、密码错误拒绝、重启新记录免弹窗及真实SFTP，最终包 GREEN。
- [ ] 独立整合审查；0.3.1最终包与相关回归、签名/DMG/SHA核对；更新说明并按既有授权上传源码和对应Release，保留0.3.0。

基线59cd883、复用已有隔离工作树，分支codex/password-host-key-update（命名沿用初始方案，不代表最终行为）。Root持有main/tests/package/docs，worker只持有新增E2E脚本。先前auto草案及未提交实现已撤回。
