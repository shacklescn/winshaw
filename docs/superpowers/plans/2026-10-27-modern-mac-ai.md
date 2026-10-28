# Mac 清爽与 AI 助手 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 将已选择的 Mac 清爽布局和三个真实 AI 辅助入口交付为 winshaw 0.2.0。
**Architecture:** 主进程负责模型配置、加密凭据和有界 HTTP 请求；React 右面板负责用户审阅上下文、请求状态与草稿投递。现有连接和文件服务保持独立，公共合同先固定，三个独立文件任务并行，根代理完成组合和包内测试。
**Tech Stack:** 现有 Electron/React/TypeScript/xterm，Node fetch，无新增依赖。
**Spec:** `docs/superpowers/specs/2026-10-27-modern-mac-ai-design.md`

## Global Constraints

- 版本 0.2.0，macOS 13+ arm64，最小窗口 1060×700。
- API Key 不进入 renderer/bootstrap/export/错误明文；safeStorage 加密失败不写明文、不丢旧密钥。
- 问题 4,000、上下文 12,000、回答 32,000 字符；响应 512 KiB；超时 90 秒；非流式，能取消。
- 不自动运行命令、不自动发送上下文；AI 草稿清除既有广播选择并验证原连接仍有效。
- 保留现有 Cmd+W/Q/字号、SSH/SFTP、对比度和用户配置语义；终端由连接 ID 保持实例。

## Review Focus

- 服务地址改变后旧 token 不得发送到新服务；Task 1 测试显式换密钥/移除规则。
- 网络取消、关闭窗口或切换目标后晚到结果不得继续投递；Task 1/3/4 测试。
- 错误体和恶意回答反射 token/HTML 时不得泄漏或执行；Task 1/3/4 测试。
- 已选广播多目标不能继承 AI 草稿，且分屏焦点必须准确；Task 4 的真实 SSH 回归。
- 最小窗口下双栏文件、分屏、AI 开关不能遮挡关闭/发送和模态保护；Task 2/4 视觉及交互检查。

### Task 1: AI 配置和模型服务

**Files:** Create `src/main/ai-store.ts`, `src/main/ai.ts`, `tests/ai-store.test.ts`, `tests/ai.test.ts`.
**Interfaces:** Consume `src/shared/ai.ts` frozen contracts. Export `AIStore(directory, codec)` with async `initialize()`, `read():AIConfig`, `save(AISaveConfig):Promise<AIConfig>`, `getSecret():string|undefined`. Codec is `{encrypt(text:string):Promise<Buffer>,decrypt(buffer:Buffer):Promise<string>}`. Export `AIService(store, options?:{fetch?:typeof fetch,timeoutMs?:number})` with `ask(AIRequest):Promise<AIReply>`, `cancel(id:string):void`, `dispose():void`.
- [x] Write failing tests for encrypted persistence and no plaintext/public secret; init decrypt failure preserves ciphertext; replacement encryption failure preserves old state; base/provider change with existing key requires replacement or clear.
- [x] Write failing real HTTP tests for `/chat/completions` payload, auth, Ollama no auth, redirect rejection, cancellation/timeout, duplicate ID and maximum 2 pending, invalid/missing configuration, 512 KiB/32k limits and sanitized errors.
- [x] Run tests and confirm missing-service failures; implement minimal stores/service using no new dependencies.
- [x] Run focused tests, typecheck where contracts permit, self-review, report exact commands/results. Do not edit root integration or commit unrelated files.

### Task 2: Mac 清爽外框

**Files:** Modify `src/renderer/styles.css`, `src/renderer/components/DesktopChrome.tsx`, `src/renderer/components/Transfers.tsx` only.
**Interfaces:** `DesktopChrome` becomes `{menus:DesktopMenu[],children:ReactNode}` for workspace action row and collapsible application-menu button. Export `QuickAddress({sessions:Session[],onAddress:(value:string)=>void})` with original `连接地址` accessible label. Root owns App layout and AI markup. Keep stable classes/accessible labels for existing operations.
- [x] Consolidate active CSS layers into one coherent Mac 清爽 system, 13px normal/11px secondary, 6–8px radii, modern light/dark tokens, independent terminal palette.
- [x] DesktopChrome keeps seven menus behind button `应用菜单`; preserve keyboard focus and Escape behavior. QuickAddress retains existing input, datalist and Enter submit behavior.
- [x] Style `.app-body` sidebar240/mainflex/assistant320, titlebar52, compact tabs, central toolbar, SFTP/modals/composer, empty transfer row; no vertical docking rail. At <=1200 use positioned AI overlay within app body (root gives `.assistant-panel`), opaque surface and visible close.
- [x] Empty transfer queue occupies only a compact row; existing task controls remain functional.
- [x] Root integration supplies actual Electron screenshots/test fixture; inspect and report minimum-window concerns. Do not edit App/assistant/service files or product semantics.

### Task 3: AI 面板与文本解析

**Files:** Create `src/renderer/components/AssistantPanel.tsx`, `src/renderer/ai-response.ts`, `tests/ai-response.test.ts`. Own panel markup only; Task 2 styles it.
**Interfaces:** Export `AssistantPanel({api,open,connection?,contextSnapshot,onDraft,onClose})`. `connection` is `ConnectionInfo`; `contextSnapshot(source:'selection'|'recent'):string`; `onDraft(command:string,connectionId:string):void`; `api:WinshawAPI`. Root passes focused visible connection and read-only terminal snapshot.
- [x] Parser tests pin fenced shell blocks versus plain text, HTML stays text, incomplete fences, language handling. Export `parseAIResponse(text)` blocks `{kind:'text'|'code',text:string,language?:string}`; only shell/empty-language code offers draft.
- [x] Panel with modes command/error/logs, prompt/context textareas, explicit attach selection/recent actions, editable preview, send/cancel, answer+copy/draft, config Modal. Model config follows public contracts; no key returned to DOM after save.
- [x] Abort and clear request/response/context when target changes or disconnects, cancel on close/unmount; guard late response with request ID/generation. Draft action carries captured connection ID and is disabled if invalid.
- [x] Config UI validates empty model/address and gives exact provider endpoint guidance; unconfigured UI has no fabricated replies. Cancel/clear/retry render errors; no request auto-submission or hidden terminal writes.
- [x] Run parser tests/typecheck and provide report. Root adds real Electron tests for IPC, stale targets, HTML safety and no-execution.

### Task 4: Integration、回归与交付（root）

**Files:** `src/shared/ai.ts`, `src/shared/types.ts`, main index/preload, renderer App/Terminals, scripts/UI tests, package/docs.
- [x] Freeze contract first; write root integration checks before implementation. Connect AIStore safeStorage lifecycle and AIService trusted IPC. Cancel all service requests on window close.
- [x] Move QuickAddress to titlebar, DesktopChrome to main action row after tabs, remove rail, add visible AI/sidebar toggles; preserve menu operations/labels.
- [x] Add bounded `terminalSnapshot(id,source)` from public xterm selection/buffer (latest 12k), no raw private log or session secrets.
- [x] AI draft validates captured target, clears all broadcast selections, loads existing compose editor, requires explicit target/send. Pending result switching target aborts and cannot bind to another session.
- [x] New Electron `test:ai` against loopback HTTP+SSH verifies configuration/no-key echo, explicit context, mode reply, command draft no execution, broadcast reset, stale/cancel replies, XSS text, panel open/close retains terminal I/O. Adapt `test:chrome` to new menu entry.
- [x] Run typecheck, all unit/integration tests, build, relevant real UI/chrome/AI/font/mac-shortcut/contrast and smoke. Inspect 1440×940 plus 1060×700 light/dark screenshots.
- [x] Final independent review with diff/report files; resolve findings. Build/sign/verify app, run focused final-package tests, make/verify DMG+checksum, update README and validation record, commit and attach final artifact paths.

- [x] 2026-10-28 用户手动解锁后，最终 `.app` 重跑默认 `pnpm test:ai`：原生密钥保存、回答反射界面检查及完整 AI 工作流通过；详见 `docs/VALIDATION-0.2.0.md`。

## Execution record

User chose Mac 清爽 after interactive preview. Implementation proceeds under that authorization; no duplicate design/implementation-method confirmation. Proactive parallel delegation uses disjoint ownership and frozen contracts to avoid shared-file conflicts. Worktree created and attached via native tool; original checkout and running app remain untouched.

0.2.0 app and DMG built, strictly signed and checksum verified. All 81 tests/typecheck passed. Source regression and final packaged chrome/smoke/font/mac-shortcut suites passed. Final packaged no-key AI workflow passed. On 2026-10-28, after the user manually unlocked the Mac, the final package passed the full default AI workflow including native Keychain save and reflected-key rejection. The unchanged DMG and delivered copy have matching SHA-256; strict app signing verification passed again. Review findings, evidence and limitations are recorded in docs/VALIDATION-0.2.0.md.
