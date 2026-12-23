# Brief: tirion-loop.js

Write `tirion-loop.js` in this folder. It is a throwaway overnight smoke test, not product code, but it must be correct and robust because nobody will watch it run. It will be copied to a Google Cloud VM at `/opt/nightshift-test/loop/tirion-loop.js` and run by systemd as `node loop/tirion-loop.js` with working directory `/opt/nightshift-test`, as the Linux user `paveenkumar`, for about 8 hours.

Node 22 ESM. Only `node:` built-ins plus `@future-agi/omega-core` (1.4.2, installed in this folder's `node_modules` and in `/opt/nightshift-test/node_modules` on the VM). No other dependencies.

Read these first:
- `/Users/paveenkumar/Documents/Sparks/batman/agent/long-agent.js`: the pattern to follow for the Omega durable task runtime (FileOmegaDurableTaskJournalStore, planOmegaDurableTaskRecovery, runOmegaDurableTaskEpoch, takeOverStepIds, activity vs compute steps, priorResults, status/reset commands, SIGINT handling). Read only; do not change it.
- `/Users/paveenkumar/Documents/Sparks/batman/harness/lib/model.js`: how to build the OpenCode Go provider with `StructuredResponsesProvider`. Read only.
- `node_modules/@future-agi/omega-core` (README.md and `dist/*.d.ts`) for the exact `runAgent` and `runOmegaDurableTaskEpoch` signatures. Don't guess them.

## What it does

One hard goal, worked on cumulatively in one workspace, in small steps, each done by the Tirion CLI headless.

GOAL (use this exact text as a constant):
"Extend nightshift-todo-app with user accounts (register/login with hashed passwords using node:crypto scrypt, token auth on todo routes, each user sees only their own todos), tags on todos (add/remove, filter by tag), search (?q= on title, case-insensitive), and due dates with an overdue/reminders endpoint (GET /todos/due?within=hours). Every feature has tests, and the existing tests keep passing. No new npm dependencies."

The app (https://github.com/P-aveen06/nightshift-todo-app, public) is an npm workspaces repo: `server/` (Express 5, in-memory store, `node --test` tests that listen on 127.0.0.1) and `web/` (React 19, vitest). API is under `/api/todos`. `npm test` at the root runs both.

## Configuration (env vars, with defaults)

| env | default |
|---|---|
| NIGHTSHIFT_DIR | `/var/lib/nightshift` |
| REPO_URL | `https://github.com/P-aveen06/nightshift-todo-app` |
| TIRION_BIN | `/home/paveenkumar/.local/bin/tirion` |
| TIRION_PROFILE | `chatgpt` |
| TIRION_MODEL | `gpt-6-luna` |
| TIRION_EFFORT | `medium` |
| TIRION_TIMEOUT_MINUTES | `25` |
| STEP_PACE_MINUTES | `35` |
| LIMIT_WAIT_MINUTES | `15` |
| LIMIT_MAX_RETRIES | `8` |
| SKIP_NPM_CI | unset (set `1` to skip `npm ci`, for local smoke tests) |
| TEST_CMD | `npm test` (run through `sh -c`) |
| OPENCODE_API_KEY | unset; OPENCODE_MODEL default `gpt-6-luna` |

Paths derived from NIGHTSHIFT_DIR: workspace `tirion-ws/todo-app`, Omega journal `tirion-journal.jsonl`, run log `tirion-runs.jsonl`, per-run Tirion files in `tirion-logs/` (result JSON, stdout, stderr per run, named by step and attempt). Create the dirs that are missing.

## Omega durable epoch

taskId `tirion-goal`, epochId `epoch-1`, `FileOmegaDurableTaskJournalStore` at the journal path. `takeOverStepIds` = the plan's `startedStepIds` (steps interrupted by a kill or reboot). `claimLeaseMs` = 4 hours (a step can wait out several usage-limit pauses; the lease must exceed the longest step). Steps are declared statically up front:

1. `setup` (activity): `rm -rf` the workspace, `git clone --depth 1 REPO_URL` into it, `git remote remove origin` (so nothing can ever be pushed), `npm ci` (unless SKIP_NPM_CI), run TEST_CMD and record whether the baseline passes, then a local baseline commit (`git commit --allow-empty`). Result: `{ baselineSha, baselineTestsPassed }`. Retry the clone/npm ci up to 3 times, 60 s apart, then throw.
2. `plan` (activity, so it is journaled once and replayed, never re-planned): if OPENCODE_API_KEY is set, an Omega agent (`runAgent` with a `StructuredResponsesProvider` built like model.js) splits GOAL into exactly 12 ordered, cumulative steps, each `{ id, title, prompt, doneWhen }`, each small enough for one Tirion run of under 25 minutes. Validate the shape (exactly 12, all four strings non-empty); try twice. If there is no key, or both tries fail, use a hard-coded fallback list of 12 steps in this order: users model and store; register endpoint (scrypt-hashed passwords); login endpoint issuing tokens; auth middleware on todo routes; per-user todo scoping; tags on todos (model); tag add/remove endpoints; filter todos by tag; search ?q= on title, case-insensitive; due dates on todos; GET /todos/due?within=hours overdue/reminders endpoint; final hardening and full test pass. Write a real prompt and doneWhen for each fallback step. Result: `{ path: "omega-agent" | "fallback", reason, steps }`. Never log or print the key.
3. `step-01` … `step-12` (activity): see below. Never throw from these; failures are a result.
4. `summary` (compute, pure: built only from priorResults): counts by status (done, failed, skipped_limit), total tokens (sum each usage field), total Tirion minutes, total Tirion runs, last step's testsPassed as the final test result, and the list of checkpoint commits (step id, title, sha, status).

After the epoch returns: print the summary, run `git log --oneline` in the workspace and print it, append a `loop_done` event (with the summary and the git log lines), and exit 0 if the epoch succeeded, 1 otherwise.

## Each step-NN

The step reads its `{ title, prompt, doneWhen }` from `priorResults.plan.steps[NN-1]`, and the last checkpoint sha from the latest earlier step result that has a `commitSha` (or `setup.baselineSha`).

1. Record the start time. Always `git reset --hard <last checkpoint sha>` and `git clean -fd -e node_modules` first (idempotent). If this step is in takeOverStepIds, log a `reset_to_checkpoint` event with the sha.
2. Run Tirion with the step prompt (below). Usage-limit handling: if a Tirion run fails and its stderr, error or final text matches `/usage limit|rate.?limit|quota|429|too many requests/i`, log `limit_hit`, wait LIMIT_WAIT_MINUTES and retry, up to LIMIT_MAX_RETRIES times; after that the step ends with status `skipped_limit` (reset to the checkpoint, no commit, result still recorded). Any other Tirion failure gets 1 retry (log `retry`); if it fails again, carry on to the tests anyway with what is in the tree.
3. If any `package.json` or `package-lock.json` changed since the checkpoint, run `npm ci` again (unless SKIP_NPM_CI) and note `depsChanged: true`.
4. Run TEST_CMD (10-minute timeout), keep the last ~8000 characters of combined output. If it fails, give Tirion one fix run with that output (same limit handling), then run the tests again.
5. `git add -A` and a local commit `step-NN: <title>` (author `nightshift-loop <nightshift-loop@localhost>` via `git -c user.name=… -c user.email=…`, `--allow-empty`), even when tests fail, so the next step builds on it. Never push; there is no remote. Log a `checkpoint` event with the sha.
6. Result: `{ title, status: "done" | "failed" | "skipped_limit", commitSha, testsPassed, filesChanged (git diff --name-only against the checkpoint, count), diffStat, tokens (summed over this step's Tirion runs), durationMs, tirionRuns, tirionMinutes, depsChanged }`. `failed` = tests still failing at the end or Tirion failed twice.
7. Pacing: wait until STEP_PACE_MINUTES have passed since the step started (no wait if already past).

### Tirion invocation

`spawn(TIRION_BIN, ["-C", workspace, "--mode", "build", "--access", "auto", "--build-provider-profile", TIRION_PROFILE, "--build-base-model", TIRION_MODEL, "--reasoning-effort", TIRION_EFFORT, "--prompt-permission-mode", "auto-approve-ask", "--format", "result-json", "--result-file", <file>, "--timeout", String(TIRION_TIMEOUT_MINUTES * 60), "-q", "-p", "-"])`, prompt written to stdin, stdout and stderr captured to files. Backstop: if the child is still alive 3 minutes after the timeout, SIGKILL it. Keep a module-level reference to the running child for the signal handler.

Read the result JSON (it may be missing if Tirion crashed). Fields observed in a real run: `exit_code`, `exit_classification` ("success" on success), `outcome.status`, `final_text`, `error`, `tools.{calls,successes,errors}`, `effective_model`, and `usage.turn` with `input_tokens`, `output_tokens`, `reasoning_output_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `estimated_usd_micros`. Tokens = every numeric field directly on `usage.turn`. A run succeeded when the process exit code is 0 and `exit_classification === "success"`.

### Step prompt

Build it from: a one-paragraph description of the repo; the GOAL; the titles and statuses of the steps already done; "THIS STEP (k of 12): title", the step prompt and "Done when: doneWhen"; and these rules: Read the code first. Do only this step, add or update tests for it, keep all existing tests passing. No new npm dependencies. Don't use the network. Don't commit, push, or change git config or remotes. If the previous step's tests were failing, fix that first. Plus this note: "Your shell sandbox cannot open sockets, so the server tests (which listen on 127.0.0.1) fail inside it with EPERM. That is the sandbox, not the code: don't work around it or change the tests for it. After you finish, the harness runs `npm test` outside the sandbox and will send you any real failures." The fix-run prompt gives the failing test output tail and asks to make all tests pass while keeping this step's feature.

## Run log

Append one JSON line per event to `tirion-runs.jsonl` (use `appendFileSync`, so a kill loses nothing), always with these keys, `null` when not relevant: `ts` (ISO), `event`, `step`, `attempt`, `model`, `effort`, `durationMs`, `tokens`, `exitCode`, `testsPassed`, `filesChanged`, `error`, plus any extra keys the event needs (`sha`, `titles`, `path`, `summary`, …). Events: `loop_start`, `recovery` (on every start: how many steps are already done and which were interrupted), `setup_done`, `plan_done` (path, reason, the 12 titles), `task_start`, `tirion_done` (one per Tirion run, with tokens, durationMs, exitCode, status, and the first 300 chars of the error if any), `limit_hit`, `retry`, `tests` (passed or not), `reset_to_checkpoint`, `checkpoint`, `task_done`, `stopped`, `loop_done`. Also print a short human line to stdout for each event (it goes to the journal).

## Commands and signals

- `node tirion-loop.js` runs or resumes. `node tirion-loop.js status` prints the recovery plan (like long-agent.js). `node tirion-loop.js reset` deletes the Omega journal only (not the run log or workspace) and says so.
- SIGINT and SIGTERM: kill the running Tirion child (SIGTERM), log `stopped`, exit 130. A second signal exits at once.
- Unhandled errors must not be swallowed silently: log an `error` event and exit 1 (systemd restarts it and Omega resumes).

## Done when

- `node --check tirion-loop.js` passes and `npx eslint tirion-loop.js` (config in this folder: eslint recommended + sonarjs recommended) reports no errors; fix warnings where it is reasonable.
- Keep functions small (SonarJS cognitive complexity ≤ 15 each).
- Do not run the loop for real here (no network, no real Tirion runs). Only write the file and lint it. A separate smoke test with a fake Tirion will be run afterwards.
