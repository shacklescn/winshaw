# winshaw 0.3.1 — 主机指纹变化确认

日期：2026-10-29，Asia/Shanghai。基线 `59cd883`。

## 原因与行为

旧版在已知 `host:port` 的主机指纹不一致时直接报错并返回拒绝，密码还未发送。服务器重装后需手动删除旧记录，测试环境操作繁琐。

新版弹出“主机指纹已改变”，展示地址和旧、新 SHA256 指纹。默认与关闭操作都是取消；只有选择“信任新指纹并连接”才替换本机记录并继续 SSH 认证。不变的指纹继续直接连接，首次信任保持原有行为。信任确认与密码/私钥认证分别进行，信任后密码错误仍拒绝登录；本次确认会立即保存新指纹。

未增加跳过指纹或密码成功后自动更新的策略。主连接与单级跳板继续分别经过既有 hostVerifier，SFTP 仍使用实际主机指纹识别服务器。确认期间若另一连接更新记录，会重新展示当前记录再询问。指纹写盘成功后才切换内存；写盘失败保留旧内存记录并拒绝本次连接。

## 验证证据

- 基线全套 120/120 通过。新增5项主机信任测试，在提取的旧逻辑上1通过、4失败；变更确认实现后4通过、1失败，明确复现旧 trustHost 写盘失败却改变内存的问题，修正提交顺序后5/5通过。
- 最终 `pnpm test` 为125通过、0失败、0跳过。`pnpm typecheck` 与 `git diff --check` 通过。
- 真实 Electron `test:host-key` 先在旧构建失败于缺少“信任新指纹并连接”，在新构建通过。最终 arm64 应用再次通过：同地址与端口更换服务端密钥、显示两组指纹、默认取消且0次认证/内存与磁盘保留旧值、明确确认后替换并登录、错误密码仍失败、真实 SFTP、重启新指纹免重复提示，无 renderer 错误。
- 最终 arm64 应用的 `test:keys`、`test:shortcuts`、默认完整 `test:ai`、`smoke` 全部退出码0。覆盖本机加密 Key 导入导出/独立跳板口令、Mac 关闭操作、AI 原生密钥加密与回显保护、实际终端和 SSH/SFTP 上传下载编辑内容一致、正常退出重开。
- `pnpm package:mac` 成功，Info.plist为0.3.1，`codesign --verify --deep --strict` 通过。
- 独立整合审查为 Spec PASS / Quality PASS，无 P1/P2/P3；审查者独立运行5项 focused 测试，全部通过。
- `pnpm package:dmg`、`hdiutil verify` 通过。只读挂载后再次验证应用签名，主程序、app.asar 和 Info.plist 的 SHA-256 与已测试应用一致，Applications 链接存在。交付到原工作区的镜像副本校验值一致。

包内回归使用 `WINSHAW_APP=.../release/0.3.1/mac-arm64/winshaw.app/Contents/MacOS/winshaw`、独立临时 profile 和本机 SSH/SFTP/HTTP 服务。原生指纹弹窗在 Electron dialog 边界提供测试选择，实际弹窗选项、可信 IPC、密码认证与持久化仍使用产品代码；未宣称自动化实际点击所有系统原生控件。未使用生产服务器、业务私钥或外部模型凭据。

## 产物与范围

- `release/0.3.1/mac-arm64/winshaw.app`
- `release/winshaw-0.3.1-arm64.dmg`
- 镜像137638161字节，SHA-256：`f50265de7e9ece432f96c909bc88d76e6c974bf0734b96c2a3bf312443a33385`。
- Apple Silicon、macOS13+本地测试版本；本地 ad-hoc 签名，未做 Developer ID 签名/公证，未提供Intel包，未在所有最低系统版本实测。

原有0.3.0镜像与用户配置保留。指纹确认不替代对服务器身份的核对。

## 发布核对

2026-10-29 已发布 [GitHub Releases v0.3.1](https://github.com/shacklescn/winshaw/releases/tag/v0.3.1)，设为最新正式版本。标签对应源码 `eac5254eae0b0d9187fb8d42fb3d419bffcd1eca`；后续文档提交只补发布证据，不改变应用代码。

先上传草稿并核对，再发布后重新通过 GitHub API 核对：两个附件均为 uploaded，镜像大小与上述 SHA-256 一致；`SHA256SUMS` 为90字节，SHA-256 为 `19bbc700c466870696b79eba1247d4cdbc58202d862eaa255289b69faa7f4bea`。GitHub 计算的 digest 与本地一致，v0.3.0及附件保留。
