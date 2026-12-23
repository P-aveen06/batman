# Slice H0: board backend gaps (Nightshift board, Cloudflare Worker + D1)

Repo: this repository (npm workspaces `board` and `harness`). Work only inside `board/`.
Do not touch anything under `harness/`, `evals/`, `agent/`, or any file outside `board/`. Several files there have uncommitted changes from other work: leave them exactly as they are.

## Rules
- No git writes of any kind (no commit, stash, checkout, reset, add, push).
- No new dependencies. No new migration unless one is truly needed (none should be: `tasks.acceptance_checks` and `leases` already exist in `board/migrations/0001_init.sql`).
- Keep every existing test passing. Do not edit or delete existing assertions; only add tests.
- Code must pass `npm run lint` at the repo root (ESLint with eslint-plugin-sonarjs recommended). Keep functions small, cognitive complexity low, no nested ternaries, no duplicated string literals over 3 uses.
- Match the existing style: 4-space indent, double quotes, ES modules, the helpers in `board/src/worker/http.js` (`readInput`, `nonBlank`, `json`, `conflict`, `HttpError`, `notFound`).

## Existing code to read first
- `board/src/worker/routes/harness.js` (claim, heartbeat, events, result; `leaseEpoch(request)` reads `X-Lease-Epoch`; `leaseConflict()` → 409)
- `board/src/worker/db.js` (`activeLease(db, id, now, epoch)`, `appendEvent`, `patchTask`, `listTasks`, `card`)
- `board/src/worker/rules.js` (`jobResult`), `board/src/worker/routes/tasks.js` (`list`)
- `board/src/ui/board-model.js` (`badgeText`), `board/src/ui/components/CardFace.jsx`
- Tests: `board/test/harness.test.js`, `board/test/rules.test.js`, `board/test/tasks.test.js`, `board/test/support.js` (`call`, `harness`, `claim`, `heartbeat` pattern with `epoch`), `board/test/ui/*`

## Changes

1. New route `POST /api/harness/tasks/:id/acceptance-checks`.
   - Harness Bearer auth already applies to every `/api/harness/` path (index.js).
   - Body: `{ "acceptance_checks": [ ...array... ], "idempotency_key": "<non-blank>" }`.
   - Requires a live lease whose `epoch_id` equals the `X-Lease-Epoch` header AND whose `job` is `build`. Missing header, wrong epoch, expired lease, or a non-build lease → 409 (`leaseConflict()`).
   - Only allowed while the task's `attempt` is 1; otherwise 409 with message "Acceptance checks are frozen after attempt 1".
   - Saves the array to `tasks.acceptance_checks` (reuse `patchTask` or a small new db function) and appends a timeline event `{actor:"harness", kind:"acceptance_checks", summary:"Saved N acceptance checks", details:{count:N}, idempotency_key}`. Replaying the same idempotency_key returns 200 with the same result and does not double-write the event.
   - Returns 200 with the updated card (`card(row)` shape).
   - Validate `acceptance_checks` is an array (400 otherwise). Do not deep-validate the check schema here.

2. `POST /api/harness/tasks/:id/events` must check the lease: require `X-Lease-Epoch`, and a live lease for the task with that epoch (`db.activeLease(database, id, now, epoch)`). Missing header or no match → 409. A replay of an existing idempotency_key still returns the saved event with 200 even if the lease has since been released (check `db.getEventByKey` first, like `result` does).
   - Update the existing events tests in `harness.test.js` that post events so they send the claimed epoch (only add the header; do not change their assertions). Add tests: wrong epoch → 409, missing header → 409, expired lease → 409, replay after release → 200.

2b. `POST /api/harness/tasks/:id/heartbeat` must also require `X-Lease-Epoch`: a missing header → 409 (today `db.heartbeat` accepts a NULL epoch; make the route reject it before calling db). Update existing heartbeat tests only if any call heartbeat without an epoch (add the header; keep assertions). Add a test: heartbeat without the header → 409.

3. Retry limit boundary. `jobResult` holds the card when `task.attempt >= task.retry_limit` on a validation red; the board shows "Attempt N of retry_limit", so the retry_limit-th red must park the card. Keep this behaviour and add tests in `rules.test.js` that pin the boundary:
   - retry_limit 1: the first red (attempt 1) → `on_hold`, `needs_you`.
   - retry_limit 2: red at attempt 1 → build attempt 2; red at attempt 2 → `on_hold`.
   - a card resumed from on_hold with attempt already == retry_limit that reds again → `on_hold` (no attempt beyond the limit).
   If any of these fails against the current code, fix `jobResult` minimally so that no card ever reaches `attempt > retry_limit`, and say so in your summary.

4. Derived stall flag on `GET /api/tasks`.
   - For each card, add `stalled: boolean` and `stalled_since: string|null`. `stalled` is true only when `run_status === "running"` AND the task's lease row is missing or `expires_at <= now`. `stalled_since` is the lease's `expires_at` when one exists, else the task's `updated_at`; null when not stalled.
   - Compute it in SQL in `listTasks` (LEFT JOIN leases, pass `now` in) or in the route; do not store it. `now` comes from the route context (`context.now`), which tests fake with `vi.useFakeTimers`.
   - Existing tests compare full card objects (e.g. `tasks.test.js:17` adds `last_gate: null`); update those expectations only by adding `stalled: false, stalled_since: null`.
   - Add a test: claim a card, advance time past `LEASE_MINUTES`, GET /api/tasks shows `stalled: true` and `stalled_since` = the lease expiry; heartbeat-free non-running cards are never stalled.
   - UI: in `badgeText` add `stalled: card.stalled ? "Stalled" : null`, and in `CardFace.jsx` render `<span className="badge stalled">Stalled</span>` when set. Add a style for `.badge.stalled` in `board/src/ui/styles.css` matching the existing badge style (warning colour). Add a test in `board/test/ui/board-model.test.jsx` for the label.

## Verify before you finish
- `npm test --workspace board`
- `npm run lint`
Report the files you changed and the test counts.
