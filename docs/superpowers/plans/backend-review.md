# R1 backend review — 2026-10-23

Scope: `src/main/**`, `src/shared/types.ts`, and backend tests, against the approved design and implementation plan. Renderer excluded. Reviewed the updated common `prepareCredentials` implementation in `src/main/index.ts`; the earlier encrypted-key jump prompt omission is fixed. This report records actionable findings in the reviewed snapshot; fixes need a follow-up check.

## Findings

### [P1] Serialize writers targeting the same destination

**Location:** `src/main/transfers.ts:90–105` (scheduler), with writes at `:157`.

Two queued overwrite requests to the same existing destination can run concurrently because the only scheduling constraint is the global two-job limit. Both open the destination with `w`, write independently at identical offsets, and validate only byte counts/size. Their chunks can interleave, producing a file matching neither source while both tasks report `completed`. This occurs when a user uploads/downloads two same-named files from separate folders or submits a second overwrite while the first is running.

**Reproduced:** Two real 128 KiB source files contained all `A` and all `B`. Delayed source streams made B write both chunks between A's chunks. Both jobs completed; the destination's first byte was 66 (`B`), last byte 65 (`A`), and length 131072. Serialize destination writers (including owned partial/resume jobs); keep unrelated destinations concurrent.

### [P1] Do not adopt externally changed files after rejecting resume

**Location:** `src/main/transfers.ts:181–184`; ownership is subsequently accepted at `:142–147`.

When resume detects a changed destination at lines 137–138, the catch block still records that externally modified file's metadata as `job.partial`, while retaining `job.owned = true`. A subsequent full retry therefore treats somebody else's replacement as the task's owned partial. `skip` silently overwrites it, and `rename` no longer chooses a new filename. This defeats the conflict policy precisely after the correct initial conflict rejection.

**Reproduced:** Start a 32 MiB skip-policy transfer, pause, replace the destination with `EXTERNAL DATA KEEP`, resume (correctly fails with `Partial destination changed or missing`), then retry. Retry completes and replaces the external file with all 32 MiB. Clear ownership when validation proves the destination changed, and only capture a new partial after this run actually opened and wrote the destination. Add a resume-failure-then-retry regression for both skip and rename.

### [P2] Allow interrupted tasks to bind to the replacement connection on retry

**Location:** `src/main/transfers.ts:231–235`; connection allocation at `src/main/ssh.ts:38`, dead-connection rejection at `:91`.

All remote task locations retain an ephemeral `connectionId`. A lost transport causes queued/running/paused tasks to fail, but reconnecting the saved session always creates a new ID. Retry clears the task's failure and queues it with the original dead ID, so it immediately fails `SSH not connected` forever even after a successful reconnect. The IPC contract has no way to rebind a failed task. Preserve session identity and explicitly resolve/rebind to a ready replacement connection during retry, while retaining source/destination metadata checks and never replaying completed siblings.

This is an incomplete approved R1 recovery workflow: network-interrupted tasks have a retry action, but cannot recover through it.

### [P2] Scope temporary jump credentials to each connect operation

**Location:** `src/main/index.ts:79–82`; shared lookup at `:49` and map at `:94`.

Concurrent target connections using the same unsaved-password or encrypted-key jump session share one `temporarySecrets[jump.id]`. Both prepare jump credentials before target authentication. If connection A completes while B is still in its target password/passphrase dialog, A's `finally` deletes the map entry. Once B's dialog finishes, `SSHService` retrieves no jump credentials and attempts keyboard-interactive or an encrypted key without its passphrase. A valid second connection fails even though the user already supplied the jump credential. Store credentials in the individual connection's context or pass jump credentials directly into that invocation, rather than replacing/deleting a shared per-session entry.

## Approved R1 coverage needing explicit treatment

- Network failure → manual reconnect → retry existing failed queue items is not implemented successfully (finding above).
- Shell EOF correctly preserves the transport/SFTP, but there is no separate close-shell/release-consumer API. `WinshawAPI.disconnect` closes the entire transport and `index.ts:48` fails all associated transfers. The approved design distinguishes closing a terminal channel from stopping active transfers. If terminal-tab closure uses this API, the approved last-consumer lifetime requirement remains unimplemented; integration must provide a channel-close operation or an explicit transfer-preserving ownership model.

## Assessment

Backend not approved until the two reproduced data-integrity findings are fixed. No plaintext persisted secrets or host-verification bypass was found in the reviewed code. The existing loopback coverage exercises normal SSH/SFTP behavior; it does not cover the reproduced competing-writer and failed-resume ownership cases.
