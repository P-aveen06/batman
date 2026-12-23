# Slice H1: Nightshift harness dispatcher and plumbing

Repo: this repository (npm workspaces `board` and `harness`, Node >= 22.18, ES modules, `node:test`).
Write new files only under `harness/` (listed below), plus one `"start"` script in `harness/package.json`.
Do NOT modify any existing file in `harness/agents/`, `harness/lib/` (existing files), `harness/tools/`, `evals/`, `board/`, `agent/`. Several of them have uncommitted changes from other work: leave them exactly as they are.

## Rules
- No git writes of any kind (no commit, stash, checkout, reset, add, push) in this repository.
- No new dependencies. Use node built-ins and `@future-agi/omega-core` (already a dependency).
- Keep every existing test passing. Code must pass `npm run lint` at the repo root (ESLint + eslint-plugin-sonarjs recommended): small functions, low cognitive complexity, no nested ternaries, no unused vars, no empty catch blocks without a comment, `node:` imports.
- Style: 4-space indent, double quotes, named exports.
- Never print or log secret values (HARNESS_TOKEN etc.). Run-log `details` must never contain headers or tokens.
- Tests use no network beyond 127.0.0.1 and must finish in well under 60 s total: every interval/delay is injectable.

## Omega functional API (verified in spikes, version 1.4.2)
```js
import { entrypoint, task, FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
const journal = new FileOmegaDurableTaskJournalStore("/path/card-42.jsonl");
const stepA = task("01-a", async (input) => ({ a: 1 }));            // optional 3rd arg { retry: {...} }
const wf = entrypoint({ name: "build", journal }, async (input) => { const a = await stepA(input); ... return value; });
const value = await wf.invoke(input, { threadId: "build-1", signal });   // rejects if signal aborted
const state = await wf.getState({ threadId: "build-1" });
const records = await journal.list({ taskId: "build", epochId: "build-1" }); // count records with list(), never raw lines
```
Facts: re-invoking the same threadId replays finished tasks from the journal (their function is not run again). Step identity is [name, callIndex]; arguments are not part of it. Cancellation happens only at task boundaries: an abort lets the running task finish, then the next task does not start and invoke rejects. Omega retry erases failed attempts, so we log attempts ourselves.

## Board API (Cloudflare Worker; see board/src/worker/routes/harness.js)
All under `${BOARD_URL}/api/harness`, header `Authorization: Bearer ${HARNESS_TOKEN}`, JSON bodies.
- `POST /claim` body `{holder}` → 200 `{task, lease:{task_id, holder, job, epoch_id, expires_at}}` or 204 (nothing to do). `job` is build|validation|ship. `task.attempt` is 1-based.
- `POST /tasks/:id/heartbeat` header `X-Lease-Epoch: <epoch_id>` → 200 `{hold_requested}` or 409 (lease lost).
- `POST /tasks/:id/events` header `X-Lease-Epoch` body `{kind, summary, idempotency_key, actor:"harness", details}` → 200 / 409.
- `POST /tasks/:id/acceptance-checks` header `X-Lease-Epoch` body `{acceptance_checks:[...], idempotency_key}` → 200 / 409.
- `POST /tasks/:id/result` header `X-Lease-Epoch` body `{job, outcome: done|red|paused|failed, remarks?, branch?, pr_url?, pr_number?, idempotency_key}` → 200 (a replayed key returns the saved event) / 409.

## Files to create

### harness/lib/config.js
`readHarnessConfig(env = process.env)` → frozen object:
- `dataDir`: `HARNESS_DATA_DIR` or `/var/lib/nightshift`
- `boardUrl`: `BOARD_URL` (required, no trailing slash), `token`: `HARNESS_TOKEN` (required; throw a clear error naming the variable, never its value)
- `holder`: `HOLDER` or `${os.hostname()}:${process.pid}`
- `tirion`: `{ bin: TIRION_BIN || "tirion", runAs: TIRION_RUN_AS || null, profile: TIRION_PROFILE || "chatgpt", model: TIRION_MODEL || "gpt-6-luna", reasoning: TIRION_REASONING || "medium", timeoutSeconds: TIRION_TIMEOUT_S || 1500 }`
- `intervals` (ms, env-overridable for tests): `claimMs` 5000, `heartbeatMs` 60000, `leaseGraceMs` 240000 (4 min without a good beat → lease lost), `idleLogMs` 600000, `retryDelaysMs` [5000, 20000, 60000]
- `limits`: `{ maxRunTokens, maxTurns, maxToolCalls }` from `HARNESS_MAX_RUN_TOKENS` etc., with sensible defaults.
Parse numbers strictly (reject non-integers).

### harness/lib/board-client.js
`createBoardClient({ boardUrl, token, fetch = globalThis.fetch, sleep, retryDelaysMs, log })` returning:
`claim(holder)`, `heartbeat(id, epoch)` → `{hold_requested}`, `result(id, epoch, body)`, `event(id, epoch, body)`, `saveAcceptanceChecks(id, epoch, checks, idempotencyKey)`.
- Sends `Authorization: Bearer <token>` and `X-Lease-Epoch` on every per-task call.
- Retries after network errors and 5xx at the configured delays (default 5, 20, 60 s), then throws.
- 409 → throw `LeaseLostError` (exported class). 4xx other than 409 → throw `BoardError` with status and the server's `error` text (no retry).
- 204 on claim → `null`.
- Export `idempotencyKey({ card, threadId, step, kind })` → `card-<id>:<threadId>:<step>:<kind>`, deterministic (threadId is `<job>-<attempt>` or `<job>-<attempt>.r<k>`).

### harness/lib/run-log.js
`createRunLog({ file, sha, pid = process.pid, mirror })` → `{ write(entry), info(event, fields), warn(...), error(...) }`.
- Appends one JSON line per entry to `file` (`<dataDir>/state/run-log.jsonl`) with open/append/`fsyncSync`/close per line (synchronous, so a SIGKILL never loses an earlier line).
- Fields: `ts, level (info|warn|error), event, card, job, attempt, step, duration_ms, tokens {in,out,cached,reasoning}, model, sha (harness git sha), pid, details`. Omit undefined fields.
- Known events (export as `RUN_EVENTS`): harness_start, recovery, claim, step_started, step_succeeded, step_failed, step_replayed, hold_requested, paused, resumed, lease_lost, card_moved, limit_hit, model_call, tool_call, tirion_run, idle, shutdown. Reject unknown event names (throw).
- Card-facing events (claim, step_failed, hold_requested, paused, resumed, lease_lost, card_moved, limit_hit, tirion_run) are also passed to `mirror(entry)` if given. Mirroring is best effort: a mirror failure is written as a `warn` line, never thrown; await nothing on the hot path (fire and catch).
- Export `harnessSha(repoDir)` → git sha of the harness checkout via `git rev-parse HEAD` (execFile, no shell), or `"unknown"`.

### harness/lib/state.js
`createState(dataDir)` with:
- paths: `state/journal/card-<id>.jsonl`, `state/current.json`, `state/harness.pid`, `state/attempts/card-<id>-<threadId>.json`, `workspaces/card-<id>/`. Create dirs on demand.
- `journalFor(cardId)` → `new FileOmegaDurableTaskJournalStore(path)`.
- `readCurrent()` / `writeCurrent(obj)` / `clearCurrent()`. Write atomically: write `<file>.tmp`, fsync, rename. Fields: card, job, attempt, threadId, leaseEpoch, holder, pid, startedAt.
- `acquireLock()` → writes pid to `harness.pid` with `wx`; if it exists and that pid is alive (`process.kill(pid, 0)`), throw; if stale, replace it. `releaseLock()`.
- `readManifest(cardId, threadId)` / `writeManifest(cardId, threadId, manifest)` (atomic): `{ jobVersion, stepsFingerprint, startCommit, gitSha, invocations }`.
- `workspaceFor(cardId)`.
- export `stepsFingerprint(stepNames)` → sha256 hex of the joined step names.

### harness/lib/run-context.js
AsyncLocalStorage-based helper so steps can read the run without parameter threading:
`withRunContext(ctx, fn)`, `runContext()` → `{ card, job, attempt, threadId, leaseEpoch, leaseSignal, holdSignal, log, board, workspace, state }` (throws if called outside a run).
Also export `loggedStep(name, fn)` → wraps omega `task(name, ...)`: logs `step_started` before and `step_succeeded`/`step_failed` (with duration_ms and error message) after, and counts attempts itself. Replays: when the dispatcher invokes a thread whose journal already holds a finished record for a step, the dispatcher logs `step_replayed` for each such step name (derive from `journal.list(...)` before invoke) — the wrapped function itself is not called on replay.

### harness/jobs/index.js
Exports `JOBS = {}` placeholder registry `{ build, validation, ship }` → each a job module object `{ VERSION, STEPS: [names], create({ journal }) → entrypoint, onRestart?({ manifest, workspace }) }`. In H1 leave the real entries out (H2 adds them); export `loadJobs(modulePath)` that imports a module exporting `JOBS` (the dispatcher uses `NIGHTSHIFT_JOBS_MODULE` env or the default `./jobs/index.js`), so tests can inject fake jobs.
A job's entrypoint returns `{ outcome: "done"|"red", remarks?, branch?, pr_url?, pr_number? }`.

### harness/dispatcher.js
Export `createDispatcher({ config, board, jobs, state, log, clock, timers })` with `start()`, `stop(reason)`, `runOnce()` (one claim/run cycle; used by tests), plus a CLI main (only when run directly: `import.meta.url === pathToFileURL(process.argv[1]).href`) that wires the real config, board client, state, run log (mirror → `board.event` best effort) and signal handlers.
Behaviour:
1. `state.acquireLock()`; log `harness_start` with holder and harness sha.
2. Recovery: if `current.json` exists, `board.heartbeat(card, leaseEpoch)`. Accepted → log `recovery` and adopt: re-invoke the same job/threadId (journal replays finished steps). `LeaseLostError` → log `lease_lost`, `clearCurrent()`, continue. Network failure after retries → keep the file and retry recovery on the next loop.
3. Claim loop every `claimMs`; log `idle` once per `idleLogMs` while nothing is claimed.
4. On a claim: threadId = `<job>-<task.attempt>` (or the restart id, see versioning); write `current.json`; log `claim`; start heartbeats every `heartbeatMs`:
   - `hold_requested: true` → log `hold_requested`, `holdController.abort("hold")` (once).
   - `LeaseLostError`, or no successful beat for `leaseGraceMs` → log `lease_lost`, `leaseController.abort("lease_lost")`.
5. Invoke `job.create({ journal }).invoke({ card: task, lease, threadId }, { threadId, signal })` inside `withRunContext(...)`, where `signal = AbortSignal.any([holdController.signal, leaseController.signal, shutdownController.signal])` and steps see `leaseSignal` / `holdSignal` through `runContext()`.
6. Outcome → board result (idempotency key `idempotencyKey({card, threadId, step: \`result-${manifest.invocations}\`, kind: outcome})`, where `invocations` is incremented in the manifest on every fresh claim of that thread, not on recovery adoption, so a second pause after a resume gets a new key):
   - resolved `{outcome: done|red, ...}` → POST that result.
   - rejected with abort reason `"hold"` → POST `paused`, log `paused`.
   - abort reason `"lease_lost"` → report nothing.
   - abort reason `"shutdown"` → report nothing, keep `current.json` (the next start adopts the lease).
   - any other error → POST `failed` with `remarks` = a one-line error message (no stack, no secrets).
   After a result is accepted (or on lease_lost), `clearCurrent()`, stop heartbeats, log `card_moved` with the outcome.
7. SIGTERM/SIGINT → `stop("shutdown")`: abort with `"shutdown"`, let the running step finish, log `shutdown`, release the lock, exit 0 without a result.
- Job versioning: on claim/adoption read the manifest for (card, threadId). If it exists and `jobVersion` or `stepsFingerprint` differ from the job's `VERSION`/`STEPS`, start a new thread `<job>-<attempt>.r<k>` (k = next free), call `job.onRestart?.({ manifest, workspace })` (H2 resets the branch to `startCommit` there), write a fresh manifest, and log `recovery` with `details.reason = "version_mismatch"`. This does not count as a try (no board result for the old thread). Persist the chosen threadId in `current.json`.
- When the run-log gets token/model info from a step it is the step's job; the dispatcher only logs lifecycle events.
- Add `"start": "node dispatcher.js"` to `harness/package.json` scripts.

## Tests (node:test) — `harness/test/dispatcher.test.js`, `harness/test/board-client.test.js`, `harness/test/run-log.test.js`, `harness/test/state.test.js`
Use a fake board: an `http.createServer` on 127.0.0.1:0 that implements the five routes above in memory (lease with epoch, hold flag, results stored by idempotency key, 409 on wrong epoch), with knobs for 5xx-once, network drop, and forced 409. Use a fake 3-step job module (`harness/test/fixtures/fake-jobs.js`, steps `01-one`, `02-two`, `03-three`, each controllable via an in-memory or file-based switch) and tiny intervals. Use a temp data dir per test (`fs.mkdtemp` under `os.tmpdir()`), removed after.
Cover:
- claim → three steps → `done` posted once with the right idempotency key; current.json cleared.
- hold mid-step: hold_requested set while `02-two` runs → `02-two` finishes, `03-three` does not run, result `paused`; a second claim of the same thread replays `01-one`/`02-two` (logged `step_replayed`, functions not re-run) and runs `03-three` → `done`; the paused and done results have different keys.
- lease lost (heartbeat 409) → no result posted, current.json cleared.
- SIGKILL and restart: spawn `node harness/dispatcher.js` as a child with env pointing at the fake board, a temp data dir and `NIGHTSHIFT_JOBS_MODULE` = the fake jobs; SIGKILL it during `02-two`; start a new child → it adopts the lease from current.json (log `recovery`), replays `01-one`, finishes → `done`.
- version mismatch: write a manifest with an old VERSION → job restarts under `build-1.r1`, `onRestart` called, old thread gets no result.
- idempotent result retry: the board returns 503 on the first result POST → client retries with the same key → exactly one transition.
- board-client: retry delays honoured (fake sleep records them), 409 → LeaseLostError, 400 → BoardError without retry, token never appears in thrown messages.
- run-log: every line in the produced run-log parses as JSON and has ts/level/event/pid; unknown event throws; mirror failure becomes a warn line.
- state: atomic write leaves no .tmp, lock refuses a live pid and replaces a stale one.
Aim for >= 85% line coverage on the new files (`npm run test:coverage --workspace harness`).

## Verify before you finish
- `npm test --workspace harness`
- `npm run lint`
Report the files you created and the test counts.
