# UI race and transfer removal fixes

## Changes

- `src/renderer/components/Files.tsx`: each directory listing and selected-row snapshot carries the side, connection ID, requested/canonical path, readiness, and refresh revision. Rendering synchronously rejects snapshots from another context before effects run. Loading removes old rows and disables mutations, navigation, drops, and transfers; async replies must also match the current request token and context. Errors retain path navigation and refresh for recovery.
- Parent upload/download controls validate both panes' snapshots. Sources and destinations use captured canonical paths and connection IDs. File-picker continuations capture their destination before awaiting the picker.
- Host-specific back history is cleared on connection changes. Mutation, transfer confirmation, and text editor dialogs display their captured server identity and retain the captured location. Text save requires switching back to the original ready connection.
- `src/renderer/App.tsx`: consumes `transfer-removed` events so removal outside the component's optimistic control wrapper immediately updates the queue.
- `scripts/ui-regressions.mjs`: Playwright drives the built Electron application with two disposable real loopback SSH/SFTP servers. A test-only IPC gate delays actual backend listing replies; renderer state and filesystem data are real.

## Verified

All commands used the bundled Node executable on PATH:

```sh
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build
node scripts/build.mjs
node --import tsx scripts/ui-regressions.mjs
node --import tsx scripts/smoke.mjs
```

- Typecheck and production renderer/main builds passed. Vite reports its existing >500 kB chunk-size advisory.
- New UI regression passed against the final renderer: old-host and old-directory rows disappear during delayed loads; mutations and parent transfers are disabled; history cannot cross hosts; stale delayed replies do not replace the current listing; local navigation also invalidates transfer sources/destinations; failed directories recover through path navigation.
- Renaming after a tab change changes only the captured server's real file. A confirmed download after a tab change reads the original server's bytes. The text editor remains labelled and bound to the original server, disables save on the other tab, and writes only the original server after switching back.
- A transfer removed through the exposed API disappears through the backend event; the actual queue's clear-ended button removes completed work immediately.
- Existing smoke script passed unchanged: actual session form/persistence, host trust, terminal keyboard I/O, SFTP upload/download/edit bytes, themes, relaunch, no renderer errors.

No production main/shared files were changed by this UI task. Backend/shared transfer removal event changes are supplied by the parent task.
