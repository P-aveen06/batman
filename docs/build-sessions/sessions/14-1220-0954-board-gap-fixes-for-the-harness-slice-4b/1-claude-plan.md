# Tirion brief: board gap fixes for the harness (slice 4b)

Approved by Paveen 2026-12-20 (harness design questions 4, 7 and 16 "take recommendation"; non-agent board work is Claude's call).
Plan by Claude, written by Tirion. You are in a separate git worktree of batman on branch `board-gaps` (base e6d6dd5). Packages are installed; do not run npm install.

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, restore, branch, worktree). Leave changes uncommitted.
- Touch only `board/`. Never `.env`, `harness/`, `agent/`. No new dependencies.
- Keep every current behaviour not named here. Plain JS/JSX, 4-space indent, double quotes, clean for eslint-plugin-sonarjs and react-hooks.
- Schema changes go in a NEW migration `board/migrations/0002_*.sql` (0001 is already applied to the live database; never edit it).

## 1. Stalled cards (a dead harness still shows "running")
- `GET /api/tasks`: join each card's lease and add `stalled` (boolean) and `stalled_since` (the lease's `expires_at`, or null). `stalled` is true only when `run_status` is `running` and the lease has expired (or is missing). Worked out on each read in the same single query; no timer. It clears itself when the harness claims the card again.
- Card face: a warning badge "Stalled: harness not responding since HH:MM" (local time) when stalled.

## 2. Harness route for acceptance checks (lease-checked)
- `PUT /api/harness/tasks/:id/acceptance-checks` with `{ checks: [...], idempotency_key }`, Bearer token as for every harness route, and `X-Lease-Epoch` REQUIRED: it must match the card's live lease, else 409. Stores `acceptance_checks` and writes an event kind `acceptance_checks` (actor `harness`, summary "Planner set N acceptance checks").
- Each check is an object (e.g. `{ "kind": "http", "method": "POST", "path": "/api/todos", "body": {...}, "expect_status": 400 }` or `{ "kind": "manual", "text": "..." }`); validate it is an array of objects of at most 20 items, each JSON at most 2 KB; 400 otherwise. The open `PATCH /api/tasks/:id` keeps accepting checks from Paveen as today.

## 3. Events check the lease
- `POST /api/harness/tasks/:id/events`: when `X-Lease-Epoch` is sent, it must match the card's live lease, else 409 (same rule as heartbeat and result). Without the header it behaves as today.

## 4. Crashed cards go first
- `POST /api/harness/claim`: a card whose `run_status` is `running` and whose lease has expired is claimed before any queued card, whatever its column. Among several, the one whose lease expired first. Then the current order (Build, Code Validation, In PR, by position).

## 5. Out of tries: "Retry with my notes" and "Start over"
A card at its retry limit sits in On Hold with `run_status` `needs_you`.
- New `POST /api/tasks/:id/retry` `{ notes }` (public API, actor `paveen`). Allowed only for a card in On Hold with `needs_you` and `attempt >= retry_limit`; 409 otherwise. `notes` is required, trimmed, at most 4000 characters. It:
  - raises that card's `retry_limit` by 1 (one extra try), sets `attempt` to `attempt + 1`, and queues the card at the bottom of Build (same branch; the harness keeps the old work);
  - counts as one run (it is a manual move into Build) and is refused with 429 at the daily limit, exactly like a drag into Build;
  - writes an event kind `retry_with_notes` with the notes in `details.notes` and summary "Retry with my notes (attempt N of M)". The Planner will read the latest such event.
- "Start over" stays the move to To Do (attempt reset to 0). Add a `run_number` column (default 1, new migration): moving a card to To Do from any column other than To Do increments `run_number` and logs it in the `moved` event details (`run_number_before`, `run_number`). The harness uses it to tag the old work `nightshift/card-<id>/run-<n>` and start a fresh branch. Return `run_number` in the card JSON.
- UI: in the card details of an out-of-tries card, a "Retry with my notes" box (textarea + button) and a "Start over" button (moves the card to To Do after a confirm step). Show both only when the action is allowed. Errors show in the same alert as refused moves.

## 6. Tests
Workers tests for each item: stalled true/false/cleared after re-claim; acceptance-check route 401 without token, 409 without or with a wrong epoch, 400 on bad input, 200 stores and logs; events 409 on a wrong epoch, 200 without the header; claim prefers an expired running card in Code Validation over a queued Build card; retry: 409 when not out of tries, 400 without notes, 429 at the run limit, 200 path (limit +1, attempt +1, queued in Build, event with notes); start over increments run_number. UI tests: stalled badge text; retry box posts the notes; start over asks to confirm then moves to To Do.
Update `board/README.md` for the new routes and fields.

## 7. Checks at the end (report output)
`npm run lint`, `npm test` (root), `npm run test:coverage --workspace board`, `npm run build --workspace board`, `git status --short`.
