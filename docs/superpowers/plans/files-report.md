# Task 3 — files and transfer queue

Implemented `src/main/files.ts`, `src/main/transfers.ts`, `tests/files.test.ts`, and `tests/transfers.test.ts` without changing shared contracts.

## Implemented behavior

- Local and structured SFTP directory browsing, Unicode names, POSIX remote paths, separate directory/file/link types. Unsupported Unix sockets, devices and FIFOs are omitted from listings; direct stat/transfer of a special file rejects explicitly.
- mkdir, rename without implicit overwrite, recursive deletion without following links, validated chmod (0000–07777). Root mutation and malformed paths reject.
- UTF-8 text editor limited to 2 MiB; invalid UTF-8 and binary control bytes reject. Save compares size and mtime twice, writes a unique temporary file and renames into place. Conflicts preserve the original file and leave renderer-owned edited text untouched.
- Recursive upload/download including empty directories; links are visible skipped queue entries. Default maximum two running jobs. Each directory is a prerequisite task for its children; a failed directory blocks child jobs. Cancelling/removing a directory cancels pending descendants.
- Per-task progress, bytes, speed, terminal status, pause, cancellation, retry and resume. Pause waits for streams to close and records destination metadata. Resume requires the same task, unchanged source size/mtime, owned partial destination, and unchanged destination size/mtime. Retry starts from byte zero and does not re-run successful siblings.
- Default skip never truncates an existing target. Explicit overwrite rejects links and directories. Rename chooses a unique numbered name; retry does not overwrite an externally modified partial. Local inode aliases and canonical remote path aliases are checked before truncation to avoid overwriting the source itself.
- Lost SSH connections can be marked failed through `failConnection(connectionId)`. Active streams are aborted; queued and paused tasks fail rather than completing.
- SFTP write handles use a standard Node Writable because ssh2 1.17's legacy WriteStream can suppress `finish` under Node 24. Handle closure is part of normal completion and abort cleanup.

## Integration API

`FileService(getSFTP)` exposes the requested list/mutate/readText/writeText methods, plus:

- `normalize(location): FileLocation` — validates and normalizes without shell expansion.
- `stat(location): Promise<FileEntry>` — lstat semantics, mtime in milliseconds.
- `exists(location): Promise<FileEntry | undefined>` — suppresses only missing-file errors.
- `sameFile(first, second): Promise<boolean>` — local inode/device or same-connection remote realpath comparison.
- `mkdir(location, recursive = false): Promise<void>`.
- `readStream(location, start = 0): Promise<Readable>`.
- `writeStream(location, start = 0, exclusive = false): Promise<Writable>`.
- Exported `safeChildPath(parent, name)` rejects traversal, separators, drive-like names and NULs. Exported `isMissing(error)` handles Node ENOENT and SFTP status 2.

`TransferService(files, emit)` exposes enqueue/control/list/hasActive/dispose plus `failConnection(connectionId)`. Main must call it when SSH closes or fails. Destination paths are complete output paths; renderer joins selected directory and entry name before enqueue.

## Verification

Runtime: `/Users/wenxiang.qin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`.

- `node --import tsx --test tests/files.test.ts tests/transfers.test.ts`: 20/20 passed.
- `node --import tsx --test tests/*.test.ts`: 40/40 passed at the Task 3 handoff checkpoint.
- Targeted tests exercise real loopback ssh2/SFTP operations through `tests/helpers/ssh-server.ts`, remote edits, recursive binary upload/download, remote pause/resume, and actual SSH transport loss.
- Typecheck at the handoff checkpoint has no errors in Task 3 implementation; unrelated renderer `hostToForget`/`setHostToForget` work was still in progress. Root owns final complete typecheck/build verification.

## Limits and decisions

- Queue state and ownership are in memory for R1. Cancelled/failed partial files remain on disk; they are not automatically deleted. App restart cannot blindly resume them.
- Source/destination guards use size and mtime as specified, not a content hash. SFTP v3 mtime often has one-second precision. Same-size edits preserving mtime cannot be detected. Remote hardlink identity is not available from standard SFTP v3 attrs; canonical path comparison does not prove distinct inodes.
- SFTP offers no portable compare-and-swap rename. The two metadata checks narrow but cannot eliminate concurrent external modification between the final check and rename/open. Remote text save prefers OpenSSH atomic rename; standard rename fallback may reject replacement on some servers, returning a save error and preserving original contents.
- Directory expansion happens before queue insertion. A directory that cannot be listed rejects enqueue instead of producing a misleading successful batch. Very large directory trees are materialized in memory; no durable queue recovery or tree-size limit is provided in R1.
- Transfers create new files with mode 0600; preserving source ownership, permissions and timestamps is not part of this R1 transfer implementation. chmod is available explicitly.
- This task does not implement FTP/FTPS, directory synchronization, external editors or persisted transfer recovery (R2+).
