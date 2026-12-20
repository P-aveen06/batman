# Nightshift board

The React UI and Cloudflare Worker share the same origin. From the repository root, with dependencies installed:

```sh
npm run db:migrate:local -w board
npm start -w board
```

Open `http://localhost:8787`. To work on the UI with hot reload, leave the Worker running and use `npm run dev:ui -w board` in a second terminal. Vite proxies `/api` to the Worker. `npm run dev -w board` starts the Worker without rebuilding the UI.

Run the Workers and UI tests with `npm test -w board`, or generate combined coverage with `npm run test:coverage -w board`.

For local harness calls, supply `HARNESS_TOKEN` in `board/.dev.vars` (do not commit that file or any token). The D1 ID in `wrangler.jsonc` is a local placeholder. Remote database creation, setting the deployed Worker secret, and deployment are separate steps.

`GET /api/tasks` returns an object keyed by column. Cards expose booleans for `autopilot` and `hold_requested`, an array for `acceptance_checks`, and `last_gate` (`ok`, `failed`, or `null` if no gate has run). The list also reports `stalled` when a running card's lease is expired or missing, and `stalled_since` as the lease's expiry timestamp (or `null` if there is no lease). These fields are computed on each read, so reclaiming a card clears its warning. Positions are one-based; a position past the end appends, and a same-column move without a position keeps its place.

## Harness API

Harness calls use `Authorization: Bearer <HARNESS_TOKEN>`. `POST /api/harness/claim` returns `{ task, lease }` or 204 if there is no work. It recovers expired running jobs in order of oldest expiry first, then running jobs with missing leases, before queued jobs. The usual order is Build, Code Validation, then In PR, by position within each column.

Send the claim's `lease.epoch_id` as `X-Lease-Epoch` on heartbeat, event, and result requests to reject stale holders. `POST /api/harness/tasks/:id/events` returns 409 if a supplied epoch doesn't match a live lease; token-only calls still work as before. A result returns its stored event, including on replay. Without a pending hold, a `paused` result leaves the task in its current column as `paused`, and a `failed` result leaves it there as `needs_you`. A pending hold parks the task in On Hold when the harness reports its result.

`PUT /api/harness/tasks/:id/acceptance-checks` takes `{ checks, idempotency_key }` and **requires** `X-Lease-Epoch` for a matching live lease (409 otherwise). `checks` must be an array of up to 20 objects, each at most 2048 bytes when serialized as UTF-8 JSON (400 otherwise). The route replaces the stored checks and returns the `acceptance_checks` event written by `harness`. A replay with the same key and a matching live lease returns the same event without replacing the checks again. The public `PATCH /api/tasks/:id` still accepts `acceptance_checks` arrays for manual edits.

## Retrying and starting over

`POST /api/tasks/:id/retry` takes `{ notes }`; notes are required, trimmed, and limited to 4000 characters. Only On Hold cards with `run_status: "needs_you"` and `attempt >= retry_limit` may retry (409 otherwise). It increments both `attempt` and `retry_limit` by one, keeps the branch, and queues the card at the bottom of Build. The `retry_with_notes` event records the notes in `details.notes` with actor `paveen`.

Every card starts at `run_number: 1`. Moving a card to To Do from another column (including **Start over** in the UI) returns it to `idle`, resets `attempt` to zero, and increments `run_number`. The `moved` event includes `run_number_before` and `run_number`, so the harness can tag the previous run as `nightshift/card-<id>/run-<n>` and start a fresh branch. Reordering within To Do does not change the run number.

The run budget resets at midnight in Asia/Kolkata. Moving from To Do into Build, resuming a card held from Build, and retrying with notes each consume one run and return 429 when the daily limit is reached. Reorders, later jobs, and automatic fixes do not consume runs.
