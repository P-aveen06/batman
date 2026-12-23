# H1-fix: two dispatcher fixes

Repo: this repository. Edit only `harness/dispatcher.js` (and `harness/lib/run-log.js` or `harness/lib/run-context.js` only if needed for the counter), and add tests to `harness/test/dispatcher.test.js` (and `harness/test/run-log.test.js` if you touch run-log). Touch nothing else; other files have uncommitted changes from other work.

## Rules
- No git writes. No new dependencies. Keep all existing tests passing; `npm run lint` (eslint + sonarjs) clean.

## Fix 1: deterministic idempotency keys for mirrored timeline events
Today `main()` in `harness/dispatcher.js` mirrors card-facing run-log entries to `board.event(...)` with `idempotencyKey({ ..., step: randomUUID(), kind })`, so a replay after a crash can create duplicate timeline events.
Change it to `card-<id>:<threadId>:<stepId or "-">:<event>:<n>`, where `n` (1-based) counts that event kind within that step for that thread in this run context (keep the counter on the run context, e.g. a Map keyed by `${step ?? "-"}:${event}`; reset per run). Build it with the existing `idempotencyKey` helper (step = `${stepId or "-"}`, kind = `${event}:${n}`) so the format is `card-<id>:<threadId>:<step>:<event>:<n>`. Remove the `randomUUID` import if unused. Make the mirror function testable (export a `mirrorEntry(ctx, entry)` or `createMirror()` helper) and add a test: the same sequence of entries mirrored twice for the same thread produces identical keys; two `step_failed` events in one step get `:1` and `:2`; a mirror with no run context is a no-op (does not throw).

## Fix 2: a hold during the last step must not hide a finished outcome
Today `jobResult` returns `{ outcome: "paused" }` whenever `run.signal.reason === "hold"`, even when `workflow.invoke` resolved `done`/`red`/`failed`.
Change: if `invokeJob` resolved normally, post that outcome (done, red or failed) regardless of the hold. Post `paused` only when the invoke rejected and the abort reason is `"hold"`. Log `paused` only in that case.
Add tests with the fake 3-step job:
- hold requested while `03-three` (the last step) runs → result `done` posted, no `paused` line.
- hold requested while `02-two` runs → `03-three` doesn't run, result `paused` (existing behaviour kept).

## Verify
- `npm test --workspace harness`, `npm run lint`.
