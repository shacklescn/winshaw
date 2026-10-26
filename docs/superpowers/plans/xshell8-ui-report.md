# Xshell 8 classic renderer refresh report

Implemented in `src/renderer/**`; no backend, credential, host-trust, transfer service, IPC, settings schema, or package edits made by this worker. No commits created.

## Result

- Replaced the card/dashboard layout and large illustrated welcome hero with a 38px native macOS titlebar spacer, small custom winshaw mark, seven functional application menus, dense toolbar, and full-width connection address field.
- Added keyboard-operable menu popups, Escape dismissal and trigger-focus restoration, outside-click dismissal, disabled disconnected commands, and commands routed to existing callbacks.
- Added address lookup for exact saved session name/host/authority and URL parsing for `ssh://user@host:port` / `user@host:port`. New addresses only prefill the existing **新建 SSH 会话** form; they do not connect or execute shell text. Existing host/credential validation in main remains authoritative.
- Restyled Session Manager at 225px with small search/filter/header controls, yellow folder icons, dotted tree branches, compact server rows, and a functional narrow docking rail. Hiding/reopening it retains active terminal connections.
- Added tight rectangular tabs, blue selection/focus, green online dots, and constant charcoal `#283033` terminal surfaces with pale text and green block cursor in both chrome themes.
- Added a modest start page showing actual recently connected/saved sessions. Quick-command strip loads saved snippets into combination input; explicit target selection and Send remain required.
- Restyled file panes, captured-context mutation/editor dialogs, forms, broadcast controls, transfers and status bar to the same classic chrome. Existing file/queue selectors and accessibility labels are retained.
- Existing settings theme preferences are respected. The root agent owns the fresh-install light default.

## Verification

- `pnpm typecheck` — passed.
- `pnpm build` — passed; existing Vite large-chunk warning remains.
- `node --import tsx scripts/ui-chrome.mjs` — passed against actual Electron. Verified all seven menus, File and Help actions, Escape/focus, Session Manager visibility without losing SSH, address prefill, saved-session credentials route, snippet load without execution, and both themes.
- `node --import tsx scripts/smoke.mjs` — passed against actual Electron and real fixture SSH/SFTP. Covers session form/persistence, keyboard terminal I/O, tabs, split, explicit broadcast, snippet persistence/search, upload/download/edit bytes, queue clear, theme switch, and normal quit/relaunch.
- `node --import tsx scripts/ui-regressions.mjs` — passed. Covers host/path stale replies, captured mutation/transfer/editor contexts, transfer removal events and queue clearing.
- Visually inspected actual rendered light/dark images at `artifacts/winshaw-xshell8-light.png` and `artifacts/winshaw-xshell8-dark.png`, plus the official Xshell reference images. Removed an xterm viewport black/white gap by matching its native viewport background to the constant terminal color.

First integration runs exposed (and subsequent runs verified fixed): initial snippet compose state timing, duplicate broadcast accessible label, and the old smoke relaunch exact-text selector colliding with repeated start-page session names. Start-page rows now show `name · SSH`, while the sidebar keeps the exact saved session name.

Final small refinements (menu dismissal when clicking toolbar/address, Cmd+K reopening a hidden Session Manager, xterm viewport background) were typechecked, built and covered by a final successful UI chrome run. Existing full smoke and UI regression suites passed immediately before those refinements.

## Independent review fix: one-shot snippet loads

Confirmed P2: after quick-strip snippet load, editing the compose textarea, closing it and reopening could restore the stale snippet because the parent retained the load event. Added an identity-checked consumption callback: BroadcastPanel applies an incoming snippet once and clears that exact event from App, while preserving synchronous initial-state seeding so first-mount content is immediately available. A newer queued load cannot be cleared by an older consumption callback. Reopening composition after an edit/close now starts blank, matching existing compose behavior. Also removed trailing CSS whitespace; `git diff --check` is clean.

Post-fix `pnpm typecheck`, `pnpm build`, and actual-Electron `scripts/ui-chrome.mjs` passed. Root then ran the augmented script with the focused edit/close/reopen regression at lines 43–47 and confirmed PASS against the fixed build. The independent reviewer observed the regression fail before the fix, providing RED/GREEN evidence.
