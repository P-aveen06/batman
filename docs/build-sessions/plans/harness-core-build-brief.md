# Harness core build

Source of truth: the approved design doc https://claude.ai/artifact/KvdwgzFwgNynEXAfZpDSEJ (Q1 = Omega functional workflow API; spikes round 1 and 2 done).

## Facts from the spikes that the code must respect
- Omega 1.4.2 functional API: import { entrypoint, task, FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core".
  - The journal is append-only JSONL plus a lock. Count records with journal.list(), never with raw lines.
  - Step identity is [name, callIndex], and arguments are NOT part of it.
  - Cancellation happens only at task boundaries.
  - getState().previous is in memory only unless you pass a stateJournal.
  - Retry erases failed attempts, so we log attempts ourselves.
- Tirion:
  - Spawn it in its own process group and write the pgid to <workspace>/.nightshift/tirion.pgid. On a start or restart, kill any live stale group before git reset.
  - result-json has usage.turn, usage.session and provider_requests[], but no duration, so time runs yourself.
  - --session-id is an alias.
  - fail-on-ask ends the run at the first approval prompt.
  - Its sandbox can write to the host /tmp, so the systemd unit uses PrivateTmp=yes.
- Omega limits:
  - maxToolCalls ends a run silently. Check the toolResults count against the limit and log limit_hit.
  - maxTurns gives stopReason "turn_limit".
  - maxRunTokens throws OmegaSpendBudgetExceededError before the call, based on a reservation (estimated input plus max output).
  - OMEGA_TRACE_FILE is a JSON array.
- SonarCloud needs SONAR_TOKEN and posts no PR check. GitHub's "sonar" job finishes 55 to 71 s after a push.
- The fine-grained GitHub token can call markPullRequestReadyForReview.

## Slice H0: board backend gaps (non-agent)
1. POST /api/harness/tasks/:id/acceptance-checks (harness token + X-Lease-Epoch) saves the Planner's checks on attempt 1.
2. The events route checks X-Lease-Epoch for harness events and returns 409 on a mismatch.
3. Retry limit off-by-one: hold on the retry_limit-th red, not the one after. Keep the existing tests and add one.
4. GET /api/tasks adds derived stalled/stalled_since when the card is running and its lease has expired. The UI shows "Stalled" on the card.

## Slice H1: Dispatcher and plumbing (fake jobs, fake board in tests)
- harness/lib/config.js: env HARNESS_DATA_DIR (default /var/lib/nightshift), BOARD_URL, HARNESS_TOKEN, HOLDER (hostname:pid), TIRION_* command settings, limits.
- harness/lib/board-client.js:
  - Functions: claim, heartbeat (returns {hold_requested}), result, event, saveAcceptanceChecks.
  - Bearer token, sent the way harness.js expects.
  - Retries at 5, 20 and 60 s on network errors and 5xx. A 409 becomes LeaseLostError.
  - Deterministic idempotency keys: card-<id>:<job>-<attempt+1>:<step>:<kind>.
- harness/lib/run-log.js:
  - Appends JSONL to state/run-log.jsonl and fsyncs every line.
  - Fields: ts, level (info|warn|error), event, card, job, attempt, step, duration_ms, tokens{in,out,cached,reasoning}, model, sha (harness git sha), pid, details.
  - Events: harness_start, recovery, claim, step_started/step_succeeded/step_failed/step_replayed, hold_requested, paused, resumed, lease_lost, card_moved, limit_hit, model_call, tool_call, tirion_run, idle (every 10 min), shutdown.
  - Mirrors card-facing events to the board timeline. This is best effort: a failure is logged, never fatal.
- harness/lib/state.js:
  - Journal: state/journal/card-<id>.jsonl (FileOmegaDurableTaskJournalStore).
  - state/current.json, written atomically (tmp + rename): card, job, attempt, threadId, leaseEpoch, holder, pid, startedAt.
  - state/harness.pid lock.
  - workspaces/card-<id>/.
  - Attempt manifest state/attempts/card-<id>-<threadId>.json: jobVersion, step-list fingerprint, startCommit, gitSha.
- harness/dispatcher.js:
  1. Take the pid lock and log harness_start.
  2. Recovery: if current.json exists, heartbeat with its leaseEpoch. If accepted, adopt the lease and re-invoke the job. On a 409, drop the file.
  3. Claim every 5 s, and log an idle line every 10 min.
  4. On a claim, write current.json and heartbeat every 60 s:
     - hold_requested means holdController.abort("hold").
     - A 409, or 4 min without a successful beat, means leaseController.abort("lease_lost").
  5. Invoke jobs[job].invoke(input, { threadId, signal: holdController.signal }). Steps get leaseSignal through a context helper.
  6. Map the outcome to the board result:
     - done, red or paused is POSTed with an idempotency key.
     - On lease_lost, report nothing.
     - A step error is reported as failed.
  7. On SIGTERM, abort with "shutdown", let the step finish, and exit 0 without a result. The next start adopts the lease.
- Job versioning: each job exports VERSION and its step list. If either doesn't match the manifest, restart under threadId <job>-<n>.r<k> and reset the branch to startCommit. This is not counted as a try.
- Tests (node:test, fake board HTTP server, fake 3-step job):
  - claim, then done
  - hold mid-step: the step finishes, the next one doesn't run, the result is paused, and resume replays
  - lease lost: nothing is reported
  - SIGKILL and restart: the lease is adopted via current.json
  - version mismatch: the job restarts
  - an idempotent result retry
  - every run-log line parses

## Slice H2: real jobs on the existing agents (send me the Tirion brief first)
- harness/lib/tirion.js: run({ workspace, briefText, resultFile, alias, signal }) on the spike-10 pattern: detached group, pgid file, reaper, timing, parsed usage, a tirion_run line. Optional TIRION_RUN_AS through `sudo -n -u tirion -H`.
- harness/lib/git.js:
  - Branch agent/task-<id>. On attempt 1, checkout -B from origin/main; later attempts keep the branch.
  - Commit with the trailer "Nightshift-Step: <stepId>", and find a trailer commit since startCommit.
  - reset/clean.
  - Push with --force-with-lease, only to agent/* on the sample repo. The token goes through GIT_ASKPASS, never in argv.
- jobs/build.js (VERSION 1):
  - 01-prepare-branch
  - 02-plan: the Planner. On attempt 1, save its acceptance checks to the board.
  - 03-run-tirion: trailer skip, reaper, reset, Tirion, commit.
  - 04-check: npm install outside Tirion, then the tests and the acceptance checks.
  - 05-fix-if-needed: Tirion again with the failures, then commit, or "skipped".
  - 06-remarks: the Builder agent.
  - A failure to plan, or needsHuman, means failed with the reason.
- jobs/validation.js (VERSION 1):
  - 01-e2e-check
  - 02-push
  - 03-draft-pr: idempotent, so look for an existing PR first.
  - 04-wait-analysis: Sonar PR analysis for the pushed sha, every 30 s for up to 30 min. A timeout is failed, not red.
  - 05-read-gate
  - 06-findings
  - 07-fix-brief: the Gatekeeper, only if red.
  - 08-decide: pure code via verifyAcceptance.
- jobs/ship.js (VERSION 1):
  - 01-write-pr: the Shipper, with its fallback title.
  - 02-ready-pr: GraphQL markPullRequestReadyForReview, idempotent.
  - 03-post-link
- Every agent call logs model_call/tool_call lines, the step token total, and limit_hit.
- Tests use fake agents, a fake Tirion shell script and a local bare git remote. No network.

## Slice H3: deploy files (written now, deployed only on Paveen's go)
- deploy/nightshift-harness.service:
  - User=paveenkumar. Tirion runs as `tirion` through a narrow sudoers entry.
  - EnvironmentFile for /etc/nightshift/{opencode,github,sonar,harness}.env.
  - HARNESS_DATA_DIR=/var/lib/nightshift.
  - KillMode=control-group, TimeoutStopSec=10min, PrivateTmp=yes, Restart=on-failure.
- deploy/install.sh: idempotent. It sets up /opt/batman, runs npm ci, creates the /var/lib/nightshift dirs, adds the sudoers drop-in (checked with visudo -c), and installs the unit. It never echoes a secret.
- deploy/README.md: how to download the logs with gcloud compute scp --recurse.

## Done means
All tests pass, lint is clean, no secrets are found, and there is a HANDOFF note listing:
- the files
- the suggested commit messages (no co-author lines)
- what wasn't run
- the next step: the first end-to-end card on the VM, after Paveen commits and puts HARNESS_TOKEN on the VM.
