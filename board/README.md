# Nightshift board

The React UI and Cloudflare Worker share the same origin. From the repository root, with dependencies installed:

```sh
npm run db:migrate:local -w board
npm start -w board
```

Open `http://localhost:8787`. To work on the UI with hot reload, leave the Worker running and use `npm run dev:ui -w board` in a second terminal. Vite proxies `/api` to the Worker. `npm run dev -w board` starts the Worker without rebuilding the UI.

Run the Workers and UI tests with `npm test -w board`, or generate combined coverage with `npm run test:coverage -w board`. The Worker tests alone: `npx vitest run --project workers` from `board/`.

## Secrets and deployment

- `HARNESS_TOKEN` (harness calls) is a Worker secret. `BOARD_API_KEY` is optional. For local runs put secrets in `board/.dev.vars`, which is git-ignored. Never commit a token.
- `BOARD_API_KEY` unset or empty: anyone who can open the board's address can make changes. Set it with `npx wrangler secret put BOARD_API_KEY` to require it on every write: missing or wrong key gets 401. Reads (`GET`) are always open. Harness routes always need `HARNESS_TOKEN`.
- Before rolling out this Worker, apply to the deployed D1 database, in order, every migration it has not seen yet: `0002_harness_health.sql`, `0003_needs_you_reason.sql`, then `0004_projects_modules.sql`. `0004` adds projects, modules, run spans, the harness status and Tirion sessions, and seeds the existing todo app as a paused project. Its indexes make the claim and the status read only the rows they need. Do not deploy the Worker before `0004`: the Worker reads its columns.
- `RUN_LIMIT_PER_DAY` is 400 in `wrangler.jsonc`. It counts only first starts of cards. The day resets at midnight in Asia/Kolkata.
- The D1 ID in `wrangler.jsonc` is a local placeholder. Remote database creation, the secrets, and deployment are separate steps.

## Public calls (board key optional)

- Projects: `GET /api/projects`; `POST /api/projects` (`id` slug, `repo` `owner/name`; a repeated id returns the project); `PATCH /api/projects/:id` (`state` `running|paused`, name, description, sonar key).
- Autopilot: `POST /api/projects/:id/autopilot` `{ autopilot, task_ids? }` turns autopilot on or off for every open card of the project (and its modules), or only for the listed cards (1 to 500 unique ids; an id from another project returns 400 `Unknown subtask` and changes nothing). Answers `{ changed }`, the open cards that really changed. Turning it on also moves a card that finished Build or Code Validation while autopilot was off. `PATCH /api/tasks/:id` with `autopilot` does the same for one card.
- Modules: `GET /api/projects/:id/modules`; `POST /api/projects/:id/modules` (module plus subtasks in one batch, all or nothing; a repeated key returns the existing module); `POST /api/modules/:id/tasks`; `PATCH /api/modules/:id`. Unknown `depends_on` keys, self references and cycles return 400 naming the key.
- Cards: `GET /api/tasks[?project=id]`, `GET /api/tasks/:id` (task, project, module, blocks, spans, sessions), `POST /api/tasks` (`project_id`, `key`, `type`, criteria, `out_of_scope`; a repeated key returns the card), `PATCH`, `POST /api/tasks/:id/move`, `POST /api/tasks/:id/retry` (`{ notes? }`, only for a card that needs you).
- Reads: `GET /api/status` (harness state, working card, next card, waiting To Do count, needs-you count, usage) and `GET /api/run-log?project=&from=&to=` (played and unplugged time, stretches and pauses, per-project and per-card rows, Tirion sessions). The run log counts merges only from its start (`from`, else the first recorded span), because earlier merges were never timed. With `to` it is the log as it was at that time. Needs-you counts are the cards that need you now, whenever their work happened. A card's row shows its current state, or `building` while its span is open.

Acceptance criteria are sent as strings and stored as `{ id: "AC1", text }`.

## Harness calls (harness token)

- `POST /api/harness/claim` `{ holder, projects? }`. `projects` is 1 to 50 project ids; without it only `todo-app` is considered, so a harness that runs other repositories must send them. Returns `{ task, lease, project, module }` or 204.
- Claim order with the serial pipeline on, within each project: expired leases, then retries (attempt above 1), then Code Validation, then In PR, then fresh Build cards. Between projects, the one that started a card longest ago goes first. Then the next To Do card, only when nothing above is claimable and today's run limit is not used up. A paused project starts nothing but keeps finishing the cards it has.
- `POST /api/harness/tasks/:id/result` takes `blocker` (`{ code, detail, step?, links? }`, at most 5 http(s) links), `gate` (`passed|failed`, a validation red only) and `outcome: "waiting"` with `wait: { code: usage_limit|network|service_down, resume_at }`. A waiting card keeps its attempt, uses no run and is claimable again at `resume_at`.
- `POST /api/harness/status` `{ state: running|waiting, code?, resume_at?, since?, detail? }`. A waiting state needs a code. `since` is the harness's last sign of life: a running state records the silence before it as an offline pause, and a waiting state starts its pause there.
- `POST /api/harness/projects/:id/gate` `{ target: integration|main, status, checked_at, commit?, url?, merges?, conditions? }`. The latest `checked_at` is kept.
- `POST /api/harness/tasks/:id/sessions` `{ session_id, attempt, purpose, started_at, ... }`. Posting the same `session_id` again fills in the missing values and keeps the newer ones; a session id that belongs to another card is refused with 409. A session that is still open when its work span closes is stored as `interrupted`, with the span's end as its end.

Every claim, heartbeat, health post and status post refreshes the harness's last-seen time, at most once a minute. Three minutes of silence is an offline pause. A work span closes at its result, or at the last heartbeat when its lease expires.

## Existing harness and UI notes

`POST /api/harness/health` requires the harness token but no lease. It replaces the latest health report. Each failure is `{ service: sonar|github|opencode|openai, status, project? }`, or `{ service: disk, status: low_space }` with no project, where `project` is an optional project slug (up to 40 characters). A service can fail once per project, and at most 50 failures are accepted. `project` is stored and returned only when the harness sends it. `healthy` is false whenever there is any failure. `GET /api/health` returns the stored report, or null before the first post.

`POST /api/harness/tasks/:id/acceptance-checks` accepts an `acceptance_checks` array and non-blank `idempotency_key`. A live Build lease at attempt 1 can save checks and receive the updated card.

Send the claim's `lease.epoch_id` as `X-Lease-Epoch` on heartbeat, new event, acceptance-check and result requests. Results and events replay their stored event after the lease is released.

Resuming a card held from Build consumes one run, just like moving a card from To Do into Build. Reorders, retries, later jobs and automatic fixes do not consume runs.

## The real run on the board

`src/ui/run-config.js` holds the projects of the real run, which come first and stand out, and `RUN_STARTED_AT`, the time the top bar and the Run log count from. While it is `null` both show zero and "Not started yet". Set it, then build and deploy the board. What was recorded before that time stays under "Earlier tests" on the Run log page.
