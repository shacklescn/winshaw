# Xshell 8 UI scoped review

Reviewed working changes on `feat/xshell8-ui` against `df3dda1`, 2026-10-27. Scope: desktop chrome, address/form flow, command drafts, pane lifetimes, and compact layout. No product code changed by reviewer.

## Finding

- **P2 — Consume the quick-command draft once, rather than replaying it on every panel mount.** `src/renderer/components/Terminals.tsx:52–53` initializes the command from the retained `commandDraft`, and `App.tsx` never consumes or clears that value. Reproduced in real Electron: load “系统状态” from the quick strip (`uptime`), edit the textarea to `edited command`, close composition, then reopen it with the toolbar: the textarea unexpectedly contains `uptime`. Choosing a different snippet inside the composition panel has the same stale-parent-state problem. Switching to Files and back also remounts the panel and resurrects the old strip command. The earlier implementation cleared the command on remount; the new behavior silently restores an obsolete command, which is especially misleading when explicit broadcast targets remain selected during a workspace switch. Either consume a strip-load request after applying it, or keep the actual editable draft in the parent and update it on every change. Verify editing/selecting a different snippet, panel close/reopen, and Files/Terminal switching.

## Verified

- Compared both official local Xshell references with light/dark output screenshots: compact menus, toolbar, address row, session tree, rectangular tabs, charcoal terminal and blue accents match the requested direction without copied logos or unsupported placeholder commands.
- Inspected menu callbacks: existing session import/export, connection close/disconnect guards, log export, known hosts, split and theme controls remain functional routes.
- Real Electron checks: ArrowDown skips to the next enabled command; ArrowRight moves to the next menu and first enabled command; Escape closes the menu and returns focus to its trigger; clicking the address input dismisses a menu. Canceling an address-prefilled form then opening New Session yields a blank host, so no stale form prefill was observed.
- Captured and inspected 1060×700 compose/start and file workspaces (`/tmp/winshaw-review-min-compose.png`, `/tmp/winshaw-review-min-files.png`). Toolbar, sidebar, main area and both file panes have matching client/scroll widths; primary controls remain visible. Inspected supplied 1440×940 light/dark terminal screenshots; no blocking clipping or contrast issue found.
- SSH/SFTP service code and file-operation capture logic are unchanged. Sidebar visibility changes only remove the sidebar; TerminalWorkspace retains its position, keyed terminal surfaces, and existing connection-bound lifetime. Quick strip only loads text; sending still requires explicit targets and the Send action. Existing root/worker suite results are reported separately, not independently rerun here.

Initial assessment: address the P2 draft replay before final acceptance; otherwise no additional blocking regression found in this scoped review. The initial ad hoc Electron probe completed all observations, but its final temporary-profile cleanup raced app shutdown (`ENOTEMPTY`); this was a probe cleanup issue, not a UI test failure, and the temporary directory was subsequently removed.

## Resolution and approval

The P2 finding is **resolved**. The implementation now consumes the quick-strip request through `onDraftConsumed`, with identity-checked clearing in App and initial state seeding in BroadcastPanel. Independently verified in the rebuilt real Electron app: initial quick-strip load shows `uptime`; editing then closing/reopening yields a blank draft; editing then switching Files→Terminal yields a blank draft; choosing `df -h` inside the panel then Files→Terminal also yields a blank draft; explicitly selecting the same quick-strip snippet again still loads `uptime`. These checks wait for React's effect to settle; an initial immediate-read probe raced that effect, and the settled-state rerun passed with clean process shutdown and profile cleanup.

**Approved for this scoped UI/lifecycle review.** No unresolved material finding remains. Final packaging and the broader regression suites remain the root agent's verification responsibility.
