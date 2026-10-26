# winshaw R1 independent delivery review

Reviewed 2026-10-26 against the approved design and implementation plan, the prior backend review, and current `src/**`. This is a source and targeted reproduction review; the root agent owns the full test, production build, packaging and release smoke reruns. No product files were edited during review.

## Actionable findings

### [P1] Lock remote destinations across connections to the same server

**Location:** `src/main/transfers.ts:23–26`, used by the scheduler at `:100–103`.

`sameEndpoint` considers two remote paths different whenever their ephemeral `connectionId`s differ. Opening the same saved session in two tabs is supported, and each tab gets a new connection ID. Uploading two same-named files with explicit overwrite into the same remote directory through those tabs therefore bypasses the new destination reservation. Both streams truncate/write the same remote file concurrently, and size-only completion checks accept mixed content.

**Reproduced:** Two actual loopback SSH/SFTP connections to one fixture server, two 131072-byte source files consisting of `A` and `B`, and delayed source streams to force overlap. Both tasks reported `completed`; peak writers was 2; the final file was 131072 bytes with first byte 66 (`B`) and last byte 65 (`A`). This is the previous data-integrity failure through an ordinary supported multi-tab path.

**Required correction:** Reserve writes by a stable remote filesystem/server identity shared across connections, plus destination path, rather than connection ID alone. At minimum, repeated connections to the same host/port/user must share destination locks. Preserve unrelated-destination concurrency and add a two-connections-to-one-server regression.

### [P1] Invalidate old file rows before switching their connection identity

**Location:** `src/renderer/components/Files.tsx:15–24`; enabled row/mutation handlers at `:34–35`, current connection captured at `:48`.

When the active connection changes from A to B, `load()` clears the selection but leaves A's `listing.entries` visible until B's asynchronous listing finishes. The rows remain selectable, and rename/delete/chmod/open actions are enabled for those rows. Their callbacks use the new `connectionId`, so the displayed A entry can be operated on at the same path on B. The confirmation lists only the path and labels it remote, which does not expose the mismatched origin. A slow remote directory response makes this a practical wrong-server mutation window.

**Reproduced:** Bundled the unmodified `FilesWorkspace` into an isolated Electron harness. A returned `/shared/old-only.txt`; B's listing response was held pending. After switching to B, selecting the still-visible A row and confirming delete submitted:

```json
{"kind":"delete","location":{"side":"remote","connectionId":"B","path":"/shared/old-only.txt"}}
```

The pane header already displayed `host-B`. No product source or real user files were changed by this reproduction.

**Required correction:** Couple each displayed listing to its originating endpoint/path and disable actions unless that identity matches the current pane. Clear or hide stale rows immediately on endpoint changes and during pending navigation; keep the selected entries and connection captured together. Add a delayed-listing connection-switch regression covering delete, chmod, open and download.

### [P2] Propagate transfer removal to the renderer

**Location:** `src/main/transfers.ts:237–239` and `src/renderer/components/Transfers.tsx:9–10`.

The remove action deletes the backend job and returns `void`, but publishes no removal event. The renderer awaits the request without removing its copy, and `App.tsx:30–32` only inserts/updates transfer events. Consequently both “移除” and “清除已结束” leave the deleted rows visible indefinitely. A second action on such a row fails with `Unknown transfer task`.

**Reproduced:** The unmodified `Transfers` component in an isolated Electron harness called a mock backend removal that emptied the backend queue; the renderer still had one `.transfer-row`. The production event contract also has no removal event.

**Required correction:** Add a typed transfer-removed event handled by `App`, or return/refresh the authoritative queue and remove rows after successful deletion. Verify individual removal and clear-ended behavior while preserving active and failed items as intended.

## Prior fixes checked

- Same-connection normalized equal/ancestor destination locks are present, but their endpoint scope is incomplete as described above.
- Resume destination mismatch now clears partial ownership, and catch-time metadata capture is gated on an open in the current run.
- Reconnection rebinding verifies saved session/host/port/user in main, waits for old job cleanup, changes only eligible tasks, and requires explicit retry.
- Jump credentials now pass directly to each `SSHService.connect` invocation rather than a shared temporary per-session map.
- The clarified whole-connection tab model is implemented: active transfers require confirmation before explicit close; remote shell exit preserves the SSH transport/SFTP.

## Spec compliance and quality verdict

The code contains implementations for the approved R1 session management, JSON/basic OpenSSH import, terminal tabs/two panes/search/themes/log export, explicit broadcast/snippets, password/private-key/agent/interactive authentication, host trust, encrypted secret storage, single jump/local and remote forwarding, dual file panes, file mutations/bookmarks, recursive queue/conflict handling/pause/retry, and guarded text editing. Lowercase `winshaw` and the custom mark match the user's clarified naming decision. The renderer remains isolated behind an operation-specific preload, and host verification precedes SSH authentication. No new plaintext-secret persistence or host-verification bypass was identified in this review.

**Not approved for R1 delivery yet:** the two P1 findings can corrupt files or direct mutations at the wrong server, and the P2 finding leaves shipped queue controls visibly inconsistent. Fix these findings and rerun focused regressions before the final build/package smoke. At review time the required README, feature matrix and validation report were not yet present; their completion and the actual packaged-app evidence remain the root agent's delivery work. This review does not certify untested enterprise-server compatibility, Intel execution, Developer ID signing or notarization.

## Follow-up: backend destination identity fix verified

Scoped follow-up on 2026-10-26; this section supersedes the open status of finding 1 only.

**Finding 1 is resolved for the reproduced cross-tab same-path scenario.** `SSHService.endpointIdentity` (`src/main/ssh.ts:113–116`) exposes the accepted target host fingerprint; `:149` only records the target client's fingerprint, excluding the jump transport. Main wires this resolver into `FileService` at `src/main/index.ts:61`. Transfer endpoint equality and destination reservations now use that stable identity (`src/main/transfers.ts:34–37`), including existing-name reservation and source/destination self-copy checks. Remote `sameFile` resolves each path through its own connection before comparing canonical results. Different hosts cloned with the same host key may be conservatively treated as one endpoint; this can serialize independent transfers or reject a safe cross-host self-path copy, but does not recreate the reviewed corruption.

The reviewer independently ran:

```text
node --import tsx --test --test-name-pattern='two SSH tabs|removed transfer tasks' tests/transfers.test.ts
2 passed; 0 failed
```

The real SSH/SFTP two-tab regression establishes one running writer, exact complete source bytes, and rejection of same-file copying across the two connections. The second test also verifies the new typed backend `transfer-removed` event. Finding 3 remains pending end-to-end renderer verification; finding 2 remains pending UI fix review. No additional actionable defect was found within this scoped backend follow-up.

## Follow-up: UI fixes verified and review closed

Scoped follow-up on 2026-10-26; this section supersedes the earlier open status of findings 2 and 3 and the initial delivery-blocking review verdict.

**Finding 2 is resolved.** `Files.tsx:12–22` derives a render-time key from side, path, connection, readiness and refresh generation, and only exposes rows/actions for a matching loaded listing. `:30–32` rejects stale asynchronous results. Parent upload/download controls independently compare the selected snapshot's key with the current context (`:52–54`); mutations, picker uploads, downloads and text opening capture their originating location instead of looking up a later active connection. Dialogs identify the captured host, and the editor prevents saving while a different connection is selected. These changes address both the original host-switch deletion scenario and equivalent path-navigation/transfer races.

**Finding 3 is resolved.** Main emits the typed `transfer-removed` event after deleting the backend job; `App.tsx:33–34` removes that ID from renderer state. The UI control wrapper also removes a successfully deleted row, while direct API removal is covered independently by the event path.

The reviewer independently executed the existing built production renderer and main process through:

```text
node --import tsx scripts/ui-regressions.mjs
PASS: real Electron UI/SFTP host and path race guards, bound mutation/transfer/editor dialogs, transfer removal event and queue clear
exit code 0
```

The script used two real loopback SSH/SFTP servers and delayed real listing replies at the IPC boundary. It verified hidden stale rows and disabled mutation/transfer controls during host or path transitions; discarded out-of-order replies; local and remote selection/destination readiness; recovery after a failed listing; captured rename/download/editor host identity with on-disk content checks; direct-API removal and “清除已结束” clearing the rendered queue; and zero renderer exceptions.

**Final code-review verdict: approved for the reviewed R1 scope, with no remaining actionable findings from this review.** The implemented feature coverage aligns with the approved R1 matrix and the clarified whole-connection tab lifecycle; all three findings from this delivery review now have independently observed passing regressions. This is code-review approval, not a substitute for the root agent's final full-suite/build/package/startup checks, completed release documentation, or the additional UI smoke work currently in progress. Previously stated compatibility and signing verification boundaries still apply.
