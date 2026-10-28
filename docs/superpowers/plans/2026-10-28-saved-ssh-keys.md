# SSH Key 库 Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development with independent file ownership and frozen contracts. Track steps with checkboxes.

**Goal:** 交付 winshaw0.3.0 的私钥保存、会话引用及标准私钥导入导出。
**Architecture:** 独立 SSHKeyStore 管理加密材料；SSHService异步hook仅在主进程解析引用；现有会话Store保留可选ID；KeyManager和SessionForm只读取公开元数据，root连接可信IPC与原生对话框。
**Tech:** 现有Electron/React/TypeScript/ssh2/safeStorage，无依赖变化。
**Spec:** docs/superpowers/specs/2026-10-28-saved-ssh-keys-design.md

## Global constraints and review focus

材料/口令不得从IPC、bootstrap、会话JSON、事件或错误返回。safeStorage失败无明文回退、无丢旧材料。1MiB私钥、65536字符口令、500项、64MiB库；名称120字符。主/跳板分别解析，savedKeyId存在时禁止路径回退；未保存的口令仅用于本次连接。文件导出保持原字节和原口令保护、0600覆盖、取消不写。引用检查在实际删除提交前执行且不await；会话保存引用校验与保存之间不await。旧会话/路径/分组/AI行为保持。所有测试只用临时本机资料。

## Tasks

- [x] Task1 encrypted vault: `src/main/key-store.ts`, `tests/key-store.test.ts`。类 SSHKeyStore(directory,codec)，`initialize():Promise<void>`（只载入元数据和密文），`list():SavedSSHKey[]`、`get(id):SavedSSHKey|undefined`、`import(input:ImportSSHKey):Promise<SavedSSHKey>`、`rename(id,name):Promise<SavedSSHKey>`、`remove(id,assertUnused?:()=>void):Promise<void>`（guard在队列真正提交前同步执行）、`resolve(id):Promise<{privateKey:string;passphrase?:string}>`（仅主进程）、`export(id,destination):Promise<void>`。先写RED，覆盖加密/原字节/0600覆盖/失败保留/串行/绑定/密钥校验/删除guard及取消通过上层测试。
- [x] Task2 auth/reference: `src/main/ssh.ts`, `src/main/store.ts`, `tests/ssh.test.ts`, `tests/store.test.ts`。可选 hook `resolveSavedKey(id:string):Promise<{privateKey:string;passphrase?:string}>`；auth key且savedKeyId走hook、不回退；显式credentials.passphrase优先，并把有效口令加入现有错误净化集合。Store允许savedKeyId但校验ID/来源二选一；JSON导入清引用并提示。真实SSH目标与独立跳板Key测试、旧路径回归，先RED后GREEN。
- [x] Task3 UI: 新建 `src/renderer/components/KeyManager.tsx`，修改SessionForm和追加专用CSS。`KeyManager({api,sessions,onClose})`；对应 shared/ssh-keys 合同。列表/导入文件或粘贴/口令勾选/更名/删除保护/导出；只处理公开响应。SessionForm拉取元数据、来源切换清理旧字段、可嵌套打开管理并返回刷新；saved模式不展示每会话保存口令，缺失引用可修复。
- [x] Task4 root integration: shared contracts先固定，main/preload、App入口与saved模式认证分流。Key库初始化失败隔离；native导出对话框取消不写、可信IPC和引用保护。真实Electron RED/GREEN：保存Key、重启、移走源文件仍可登录、两会话引用、删除保护、导出原字节/0600、无材料泄漏、加密口令提示/取消、旧模式保留。
- [ ] Independent scoped task/whole integration review; fix findings. Full tests/typecheck/build, final arm64 package and relevant real UI/SSH/SFTP/AI regressions, sign/DMG/checksum. Update README/features/validation; commit and upload matching source and v0.3.0 Releases under existing user authorization, keep previous version intact.

## Execution

Base584c52c，复用当前适用managed工作树，branch codex/saved-ssh-keys。Root持有index/preload/App/shared/E2E；三个worker分别持有Vault、SSH/Store、UI文件。冻结合同支持并行，遵循开发者主动委派要求，不互改文件。
