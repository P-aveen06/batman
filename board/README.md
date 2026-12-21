# Nightshift board

The React UI and Cloudflare Worker share the same origin. From the repository root, with dependencies installed:

```sh
npm run db:migrate:local -w board
npm start -w board
```

Open `http://localhost:8787`. To work on the UI with hot reload, leave the Worker running and use `npm run dev:ui -w board` in a second terminal. Vite proxies `/api` to the Worker. `npm run dev -w board` starts the Worker without rebuilding the UI.

Run the Workers and UI tests with `npm test -w board`, or generate combined coverage with `npm run test:coverage -w board`.

For local harness calls, supply `HARNESS_TOKEN` in `board/.dev.vars` (do not commit that file or any token). The D1 ID in `wrangler.jsonc` is a local placeholder. Remote database creation, setting the deployed Worker secret, and deployment are separate steps.

`GET /api/tasks` returns an object keyed by column. Cards expose booleans for `autopilot` and `hold_requested`, an array for `acceptance_checks`, and `last_gate` (`ok`, `failed`, or `null` if no gate has run). Running cards with expired or missing leases have `stalled: true`; `stalled_since` is the lease expiry or, without a lease, the last card update. Otherwise, these fields are `false` and `null`. Positions are one-based; a position past the end appends, and a same-column move without a position keeps its place.

Harness calls use `Authorization: Bearer <HARNESS_TOKEN>`. A claim returns `{ task, lease }`. Send the claim's `lease.epoch_id` as `X-Lease-Epoch` on heartbeat, new event, and acceptance-check requests; these calls require a live lease. Result requests also accept the header to reject stale holders, but still allow token-only calls. An event or result replay returns its stored event even after lease release. Without a pending hold, a `paused` result leaves the task in its current column as `paused`, and a `failed` result leaves it there as `needs_you`. A pending hold parks the task in On Hold when the harness reports its result. Resuming into To Do returns the task to `idle`, since To Do has no harness job.

`POST /api/harness/tasks/:id/acceptance-checks` accepts an `acceptance_checks` array and non-blank `idempotency_key`. A live Build lease at attempt 1 can save checks and receive the updated card. While those conditions still hold, replaying the key returns the original saved card without changing the checks or duplicating the timeline event.

`POST /api/harness/health` requires the harness token but no lease. It replaces the latest global health report (`healthy` and a list of `{ service, status }` failures). The board polls `GET /api/health` to show or clear the warning banner. Apply `0002_harness_health.sql` to the deployed D1 database before rolling out this Worker.

The board allows 120 runs per day. The run budget resets at midnight in Asia/Kolkata. Resuming a card held from Build consumes one run, just like moving a card from To Do into Build. Reorders, later jobs, and automatic fixes do not consume runs.
