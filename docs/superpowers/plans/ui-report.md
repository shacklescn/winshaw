# winshaw R1 renderer implementation

The renderer is implemented against `window.winshaw` only. It uses React, local lucide SVG icons, xterm.js, FitAddon, SearchAddon and WebLinksAddon. No Node APIs, arbitrary IPC, external fonts, network images or remote scripts are used. `index.html` includes a restrictive local-content CSP.

## Implemented controls

- macOS draggable titlebar, lowercase winshaw branding with a local terminal/transfer SVG mark, deep graphite/mint workspace and persisted light/dark theme.
- Useful initial empty state with new/import actions; sidebar search by name, hostname, username, group and tags; all/favorites/recent filters, collapsible groups, connection status marks and direct connect actions.
- New/edit/duplicate/delete sessions; native key picker; password/key/agent authentication; optional password/passphrase and explicit remember checkbox; group/favorite/tags/color/keepalive/default remote path/single jump session/local and remote forwarding rules. Connection validates required fields and port ranges before submission.
- JSON/OpenSSH import via native chooser with warnings displayed, and secret-free session export. Known-host fingerprint list with separate removal confirmation. First-use trust and interactive authentication remain main-process native dialogs.
- Connection tabs appear during connecting events, show failure/disconnection status, retain terminal buffers and allow manual reconnect. Closing disconnects the connection and removes the tab. Active-transfer disconnect/tab-close actions require an explicit UI confirmation.
- xterm buffers incoming events before mounting; all open terminals remain mounted across tab/workspace switches. ResizeObserver, visibility changes, theme/font changes and split changes fit terminal geometry. UTF-8/IME, selection and normal macOS clipboard shortcuts are supplied by xterm. Search includes previous/next and case sensitivity. Current focused terminal can export a log.
- Dual-pane terminal split selects an already-open connection. Font size and theme persist. Search, split and input controls carry labels/tooltips.
- Explicit broadcast targets are selected individually from ready connections. A persistent banner identifies enabled broadcast. Normal input broadcasts only when the origin is among selected targets; other terminals remain independent. Disconnect removes a target, and closing the compose pane disables broadcast. Multi-line compose supports optional trailing Return and editable command snippets with create/update/remove controls.
- Local/remote file panes with canonical path fields, native local-directory chooser, home/back/up/refresh, filename filter, name/size/date sorting, show-hidden setting, directory navigation and type/size/time/permission details. Cmd-click, Shift-click and Cmd-A support multiple selection.
- Bookmarked paths can be added, navigated and removed. Remote bookmarks are scoped to their saved session. Local files can be revealed in Finder. Small remote text files open in a dedicated editor using the service's size limit; symbolic links remain explicitly marked.
- mkdir, rename, recursive delete confirmation and octal chmod forms. Mutation dialogs snapshot the selected entries, so a later refresh cannot silently retarget an operation.
- Upload selected local entries, native file upload chooser, folder upload chooser, download remote selections and Finder file/directory drop onto the remote pane. Every batch displays full destinations and an explicit skip/rename/overwrite policy before enqueue; skip is the default. Enqueue destinations include the source basename, as required by the service contract. Partially failed batch enqueue retains only failed requests for correction/retry.
- Transfer queue displays direction, target, byte count, progress, speed, status and service errors. Running pause/cancel, paused resume/cancel, failed/cancelled retry, ended-task removal, and completed/cancelled/skipped cleanup are implemented. Running tasks have no remove action.
- Remote editor writes the original size/mtime alongside the modified content. Errors and conflicts preserve editing text. Cmd-S saves, closing dirty text requires an explicit discard action, and disconnect disables save without discarding text.
- Handled async failures display contextual messages or dismissible error notifications. Event and DOM subscriptions clean up. Modal focus traps stay stable during typing and only the topmost modal handles Escape.

## Verification

- `pnpm exec tsc --noEmit` passed after the initial implementation and modal/path review.
- Final whole-project `pnpm exec tsc --noEmit` passed after the last modal/split lifecycle fixes.
- `pnpm exec vite build` passed after all renderer changes (Vite 8.3.5, 1,943 modules; local production assets generated). The bundled terminal currently produces one approximately 670 kB JS asset and a standard >500 kB bundler size warning.
- Packaged Electron/runtime and loopback terminal/SFTP interaction checks are owned by the root integration worker. No claim of arbitrary real-server compatibility is made here.

## Limits and behavior notes

- Terminals/queue restore only connections returned by the current live main process. App-restart connection/layout and transfer restoration are R2 scope.
- Split layout supports two terminals. Multi-level jump hosts, dynamic SOCKS, FTP/FTPS, directory sync, external editors and automation are later-release scope.
- Symlinks are shown but not followed by recursive transfer; main service enforces this behavior. Opening a non-regular remote text target can return a service error, which is displayed without changing file state.
- Native host trust, keyboard-interactive prompts, safeStorage behavior, SSH algorithm compatibility, transfer stream safety, resume semantics, and the remote text size limit are enforced by main services, not duplicated in renderer logic.
- A renderer close-tab action uses the contract's `disconnect()` method. There is no separate API to close only a shell while retaining a hidden transport for SFTP. The UI therefore warns about active transfers before closing that connection.
