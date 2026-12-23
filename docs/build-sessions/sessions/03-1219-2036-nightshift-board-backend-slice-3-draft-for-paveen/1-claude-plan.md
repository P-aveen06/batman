# Tirion brief: Nightshift board backend (slice 3) — DRAFT for Paveen

Status: APPROVED by Paveen 2026-12-19. Decisions: D1 JavaScript, D2 midnight IST, D3 one run per manual move into Build, D4 yes, D5 yes, D6 5-minute lease with heartbeat about every minute, D7 local only, D8 Vitest in the Workers runtime.
Plan by Claude, written by Tirion. Repo: batman, folder `board/`, base commit 917491a. No frontend and no agents in this slice.

## Hard rules for Tirion
- No git writes (`add`, `commit`, `push`, `tag`). Leave every change uncommitted.
- Touch only `board/`, root `sonar-project.properties`, root `eslint.config.js`, `.github/workflows/sonar-scan.yml`, root `package-lock.json` (via npm). Never `.env`, `harness/`, `agent/`.
- Only the dependencies listed here. Node ESM, 4-space indent, double quotes, as in the repo.
- **[D1] Plain JavaScript (ESM)**, like the rest of Batman. (Alternative: TypeScript.)
- Clean for `eslint-plugin-sonarjs` recommended rules.

## 1. Layout
```
board/
  wrangler.jsonc            worker "nightshift-board", D1 binding DB -> database "nightshift-board", vars below
  migrations/0001_init.sql  tables tasks, task_events, leases, run_counter
  src/worker/index.js       fetch handler: router + JSON helpers + error handling
  src/worker/routes/*.js    tasks.js (public API), harness.js (token API)
  src/worker/rules.js       pure functions: allowed moves, queue order, run limit, attempt logic (no D1)
  src/worker/db.js          all SQL in one place (prepared statements, D1 batch for multi-row changes)
  src/worker/config.js      reads env, throws if RUN_LIMIT_PER_DAY is missing or not a positive integer
  test/*.test.js            see section 7
  vitest.config.js
```

## 2. Data (D1, migration 0001)
- `tasks`: id, title, description, column (`todo|build|validation|in_pr|on_hold`), position (int, queue order within a column, top = 1), autopilot (0/1, default 0), attempt (int, default 0), retry_limit (default 3), run_status (`idle|queued|running|paused|needs_you|done`), held_from (column it was in before On Hold), acceptance_checks (JSON text), remarks, branch, pr_url, pr_number, created_at, updated_at.
- `task_events` (append-only): id, task_id, at, actor (`paveen|autopilot|harness|<agent name>`), kind (moved, picked_up, plan, tirion_build, checks, commit_push, acceptance, quality_gate, fix_brief, hold, resume, pr_opened, comment, ...), summary (one line), details (JSON text), idempotency_key UNIQUE (nullable). A repeat key returns the stored event, no duplicate.
- `leases`: task_id PK, holder, job (`build|validation|ship`), epoch_id, expires_at.
- `run_counter`: day (YYYY-MM-DD), count.

## 3. Columns and moves
Manual moves (public API, actor `paveen`):
| From | To | Allowed when |
| --- | --- | --- |
| To Do | Build | run limit not reached (**[D3]**); card becomes `queued` at the bottom of Build, or at the given position |
| Build | Code Validation | Build job is `done` |
| Code Validation | In PR | Validation job is `done` (all checks and gate green) |
| any except On Hold | On Hold | always; a running card is marked "hold requested" and the harness parks it after its current step (**[D5]**) |
| On Hold | the column in `held_from` | always; re-queued at the given position (**[D5]**) |
| any | To Do | only when not running; attempt resets to 0 (**[D4]**) |
| same column | same column | reorder (changes queue order) |
Everything else returns 409 with a reason. No move ever merges anything; In PR is the end.

Automatic moves (harness API, actor `harness` or `autopilot`):
- Build done + autopilot on -> Code Validation. Validation done + autopilot on -> In PR.
- Validation red -> Build as attempt N+1 (no autopilot needed). Fix attempt done -> Code Validation (no autopilot needed).
- Validation red on attempt = retry_limit -> On Hold with run_status `needs_you`.

## 4. Run limit (**[D2]**, **[D3]**)
- `RUN_LIMIT_PER_DAY` is required config (wrangler var, Paveen's number: 10). Missing or invalid -> every request returns 500 "RUN_LIMIT_PER_DAY is not set".
- **[D3] What counts as one run:** a manual move of a card into Build (from To Do or On Hold). Automatic retries and the later Validation and Ship jobs of the same card do not count. At the limit, the move returns 429 with "10 of 10 runs used today".
- **[D2] Day boundary:** midnight IST (Asia/Kolkata).

## 5. API
Public (no sign-in in v1):
- `GET /api/tasks` -> all cards grouped by column, in queue order
- `POST /api/tasks` `{title, description?, autopilot?}` -> 201, card in To Do
- `PATCH /api/tasks/:id` `{title?, description?, autopilot?, acceptance_checks?}`
- `POST /api/tasks/:id/move` `{to, position?}` -> 200 card, or 409 / 429 with `{error}`
- `GET /api/tasks/:id/events` -> newest first
- `POST /api/tasks/:id/comments` `{text}` -> event kind `comment`
- `GET /api/usage` -> `{day, used, limit}`

Harness (header `Authorization: Bearer <HARNESS_TOKEN>`, a Worker secret; 401 otherwise):
- `POST /api/harness/claim` `{holder}` -> the top queued card in Build, then Code Validation, then In PR that has no live lease; sets a 5-minute lease (**[D6]**; the harness heartbeats about every minute), run_status `running`, logs `picked_up`. 204 if nothing to do.
- `POST /api/harness/tasks/:id/heartbeat` -> extends the lease; returns `{hold_requested}` so the harness knows to park.
- `POST /api/harness/tasks/:id/events` `{kind, summary, details?, idempotency_key, actor}`
- `POST /api/harness/tasks/:id/result` `{job, outcome: done|red|paused|failed, remarks?, branch?, pr_url?, pr_number?, idempotency_key}` -> applies section 3's automatic moves, releases the lease.
- Expired leases: the next claim may take the card again (the harness resumes from its journal).

## 6. Config (`wrangler.jsonc`)
- vars: `RUN_LIMIT_PER_DAY` = "10", `RUN_DAY_TZ` = "Asia/Kolkata", `LEASE_MINUTES` = "5"
- secret (set by Paveen with `npx wrangler secret put HARNESS_TOKEN`, never in the repo)
- **[D7]** This slice builds and tests locally only (`wrangler dev`, local D1). Creating the real D1 database and deploying is a separate step Paveen approves.

## 7. Tests (**[D8]** Vitest with `@cloudflare/vitest-pool-workers`, real local D1, migrations applied per test file; coverage via Istanbul, lcov to `board/coverage/lcov.info`)
- rules.js: every row of the move table, allowed and refused; run-limit edges (9 -> ok, 10 -> 429, next IST day resets); attempt and On Hold after retry_limit.
- API: create, list order, reorder, move 409/429, events newest first, idempotent event (same key twice -> one row), harness 401 without token, claim order and lease expiry, result -> each automatic move, missing RUN_LIMIT_PER_DAY -> 500.
- Target 80%+ coverage on new code (Sonar's gate).

## 8. Wiring
- `board/package.json`: scripts `dev` (`wrangler dev`), `test`, `test:coverage`, `db:migrate:local`; devDependencies `wrangler`, `vitest`, `@cloudflare/vitest-pool-workers`, `@vitest/coverage-istanbul` (latest stable versions that work together).
- `eslint.config.js`: add a block for `board/src/**` with `globals.serviceworker` (Workers runtime) instead of node globals.
- `sonar-project.properties`: `sonar.tests=harness/test,board/test`, add `board/coverage/lcov.info` to `sonar.javascript.lcov.reportPaths`, exclude `board/migrations/**` and `board/.wrangler/**`.
- `.github/workflows/sonar-scan.yml`: drop the `mkdir -p board/src` step (board/src now exists).

## 9. Checks Tirion runs at the end
`npm run lint`, `npm test`, `npm run test:coverage`, `git status --short`. If the sandbox blocks `npm install`, say so and stop the install-dependent checks; Claude installs and re-runs them.
