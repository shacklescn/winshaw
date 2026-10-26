# SSH implementation report

Implemented `SSHService` in `src/main/ssh.ts`, with loopback integration tests and a reusable filesystem-backed SSH/SFTP fixture.

- Unique connection IDs, connecting/authenticating/ready/failed/disconnected events, explicit reconnect, keepalive, cleanup and cancellation.
- SHA256 host fingerprint confirmation before authentication; asynchronous confirmation rejection and same-endpoint changed keys are tested. Known-host persistence and changed-key policy remain in the root hook as agreed.
- Password, encrypted RSA/Ed25519/ECDSA private keys, `SSH_AUTH_SOCK` agent, and keyboard-interactive authentication tested against actual loopback SSH servers. Prompts preserve echo metadata; auth errors redact supplied credentials.
- UTF8 decoding across chunks, PTY resize, terminal events, 2 Mi-character per-connection in-memory logs; `getLog(id)` retains output for export. Renderer must subscribe before connecting or request retained output through integration code.
- SFTP channel is separate from the shell; shell exit preserves SFTP transport. Explicit disconnect closes both.
- Independent jump-host trust/auth, graph rejection for cycles/missing targets/multiple levels, local and remote TCP forwarding bound to `127.0.0.1`, and tunnel cleanup tested.

Validation:

- RED: targeted suite initially failed because SSHService did not exist. Implementation was developed against those integration requirements.
- `node --import tsx --test tests/ssh.test.ts`: **14/14 passed** (latest run).
- Initial full `node --import tsx --test tests/*.test.ts`: **29/29 passed**. Subsequently added file-worker tests found fixture root LSTAT handling (fixed here), plus file-service stream completion and paused-directory cancellation issues reported to that worker. Full suite must be rerun after its fixes.
- `node node_modules/typescript/bin/tsc --noEmit`: SSH files and fixture clean; final current error is missing `src/renderer/App` while renderer work is ongoing.

Compatibility limits:

- Uses ssh2 1.17 default transport algorithm negotiation, without enabling extra legacy algorithms. Fixture host key is RSA; encrypted user keys tested are RSA 2048, Ed25519, ECDSA P-256. Other server algorithms and external enterprise servers are unverified.
- Single jump level only; no SOCKS, ProxyCommand execution, agent forwarding, hardware/PKCS#11, Kerberos or certificate integration.
- Agent integration test uses macOS `/usr/bin/ssh-agent` and `/usr/bin/ssh-add` with a temporary socket/key.
- Fixture exposes a virtual POSIX `/` rooted in its temporary directory, validates symlink resolution, and binds loopback only. Its controlled echo/exit shell is a test utility, not a command executor.
