# Packaged upload smoke diagnosis (2026-10-26)

The intermittent ENOENT/empty-file assertion is caused by asynchronous predicates passed to Playwright `page.waitForFunction`. Installed Playwright 1.64.1 treats the returned Promise as truthy and stops polling immediately; it then resolves to the Promise's first result, including `false`. Consequently, the smoke assertion can run while upload is still `running`. No product, package, fixture, connection-ID, or file-buffer failure was found.

## Direct evidence

The exact packaged executable was `/Users/wenxiang.qin/Winshaw/release/mac-arm64/winshaw.app/Contents/MacOS/winshaw`. All reproduction used loopback-only `startTestServer`, disposable profiles, and real preload/IPC/SFTP.

1. In that packaged renderer, this returned after 16ms with `handle.jsonValue() === false`, instead of waiting 500ms and timing out:

   ```js
   const handle = await page.waitForFunction(async () => false, undefined,
     { polling: 10, timeout: 500 });
   ```

2. Installed dependency source is `node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/lib/coreBundle.js`, lines 25672–25735. Its polling loop at line 25707 does:

   ```js
   const success = predicate();
   if (success) {
     fulfill(success);
     return;
   }
   ```

   There is no `await` between invoking an async predicate and its truthiness check. Promise resolution subsequently adopts its value but does not restart polling when that value is false.

3. Minimal unmodified-fixture upload loops passed actual bytes, but an immediate bootstrap after the supposed terminal-status wait repeatedly showed `status: "running"`, including with only one connection. That independently refutes the wait's postcondition.

4. A temporary copy of `tests/helpers/ssh-server.ts` added only a 250ms delay before `OPEN`. With two connections and the second tab closed, the terminal-status `waitForFunction` returned false; the task still showed `running`, `transferred: 26`, `total: 26`; direct filesystem read returned `ENOENT` and fixture-root listing was empty. This deterministically reproduces the original failure without modifying product behavior.

5. Replacing only the wait in that temporary reproduction with a Node-side polling loop that awaits `page.evaluate(async predicate)` completed 10/10 uploads under the same artificial OPEN delay, same packaged app, and same two-connection/close-second sequence. Every task was `completed`, and every external read matched `winshaw end-to-end 中文\n` exactly (26 UTF-8 bytes).

## Why the visible evidence appeared contradictory

Transfer metering increments bytes before the destination has finished opening/writing. Thus `26 / 26` during `running` is valid. `TransferService.run` separately waits for pipeline completion and checks destination size before assigning `completed`; the broken test wait never established that it reached this point. Natural scheduling variation decides whether the external assertion sees no file, an empty file just opened, or the finished file. Logging or slower shutdown can accidentally hide the race.

## Scope of correction

Use a bounded helper that awaits each `page.evaluate` predicate result in Node, then retries only on false and reports final bootstrap diagnostics on timeout. This needs no product/package changes or arbitrary upload delay. Audit all `waitForFunction(async ...)` uses in smoke and UI regression scripts, including readiness, upload/download completion, exported log, and reopened bootstrap checks. A permanently-false async predicate regression proves that the helper actually polls and times out.

The temporary reproduction scripts/fixture were removed after the investigation. Product code, `scripts/smoke.mjs`, and the shared fixture were not edited by this diagnosis.
