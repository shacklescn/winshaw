# SDD ledger — plan: docs/superpowers/plans/2026-10-23-winshaw-r1.md

- Ruling: use newly initialized `feat/r1` repository in the originally empty workspace; no existing checkout needs isolation.
- Ruling: user's confirmation authorizes implementation; do not ask for duplicate plan approval.
- Ruling: parallelize modules with disjoint files and shared contract, as required by active multi-agent instructions.

| Tasks | Shared interface | Preflight |
| --- | --- | --- |
| 1→2,3,4,5 | `src/shared/types.ts` | Root owns contracts; workers may propose additions, root integrates |
| 2→3,5 | SSHService.getSFTP | Promise of ssh2 SFTPWrapper; root forwards events |
| 3→4,5 | FileService, TransferService | FileLocation paths absolute; structured calls only |
| 4→5 | WinshawAPI | Preload exposes the full contract without generic invoke |
| 1–6 | Individual task requirements | Consistent with approved R1; advanced R2–R4 remain roadmap |

Task 1: complete — typed contracts, atomic session store, validated imports, encrypted secret codec; store/security tests pass.
Task 2: complete — SSH authentication, terminals, jump, tunnels and loopback fixture; ssh-report.md.
Task 3: complete — structured files, safe editing and queue, reviewed corruption fixes; files-report.md.
Task 4: complete — UI, themes, branding, tabs/split/broadcast and file controls; reviewed host/path guards and removal events, actual UI regressions pass.
Task 5: complete — IPC/auth/lifecycle, signed local arm64 .app and verified DMG; final packaged extended smoke passes.
Task 6: complete — final independent review approved; 50 tests, typecheck, packaged smoke and UI regressions pass; README/FEATURES/VALIDATION delivered.

2026-10-26 resume: fresh unit/integration suite 46/46 and TypeScript check pass; no stale test app processes. No application package existed before this resume.
- Backend P1 fixes: normalized same-target / overlapping-target queue serialization; external target metadata cannot be adopted after a rejected resume.
- Backend P2 fixes: failed transfers rebind only after verified same session/host/port/user reconnect, requiring explicit retry; jump credentials are per-connect parameters.
- Ruling: connection tabs own both terminal and SFTP; explicit disconnect/close confirms before active transfers are stopped. Shell `exit` preserves SFTP as tested.

Final 2026-10-26: cross-connection endpoint locks use accepted target fingerprint; synchronous UI listing keys prevent old-host/path actions; backend removal event updates queues. Independent follow-up approved all three final-review findings.

Validation correction: installed Playwright async waitForFunction falsely accepted Promise truthiness. Replaced async conditions in smoke/UI regression with awaited Node polling, added 2 harness regressions, diagnosed with delayed SFTP probe 10/10. Final commands after correction: pnpm test 50/50, pnpm typecheck exit0, pnpm test:ui exit0, final .app smoke exit0. No production change was needed for this test-harness defect.

Delivery: release/mac-arm64/winshaw.app, release/winshaw-0.1.0-arm64.dmg, release/SHA256SUMS. Ad-hoc signature verified; no Developer ID/publication. Keep local feat/r1 repository and source in place; this fresh project has no base branch or requested remote integration.
