# E2E fix 2: re-queued card replays 01 and skips the dependency install

Seen on the VM (sha 5244037): card B1 failed attempt 1, was moved Build → To Do → Build. The board reset attempt to 1, so the harness reused thread `build-1`, logged `resumed`, and replayed `01-prepare-branch` and `02-plan` from the Omega journal. Step 01's new dependency install therefore never ran on this workspace (it had been created by the old code), Tirion found no node_modules, was correctly refused by the deny rule, and ended `incomplete` ("npm test cannot find express").

Fix (edit only `harness/jobs/build.js`, `harness/dispatcher.js` if needed, and their tests; no git writes):
1. Make the install a precondition of every step that runs code in the workspace, not only of journaled step 01: call `installDependencies` (already lockfile-hash cached, so cheap) at the start of `03-run-tirion` and `05-fix-if-needed` before Tirion runs, and keep it in 01. A replayed 01 must not leave the workspace without node_modules.
2. A card that comes back to Build after its previous build thread finished (result already posted: done or failed) must start a NEW thread, not replay the finished one. Today the thread id derives from job+attempt, and moving to To Do resets attempt to 1. Use the existing restart-slot mechanism (`restartSlots` / `.rN` suffix) or equivalent: if the manifest for the thread shows a posted final result, start the next slot. Crash recovery of an unfinished thread (no result posted) must still replay as today.
3. Tests: (a) replayed 01 + missing node_modules → 03 installs before invoking the fake Tirion; (b) a thread whose result was already posted is not resumed on a new claim with the same attempt — a new thread runs all steps; (c) unfinished thread still replays.
Verify: `HOME=$(mktemp -d) GIT_CONFIG_NOSYSTEM=1 npm test --workspace harness`, `npm run lint`.

## Part B: credential health check (added 2026-12-21; run only after Paveen says yes)
Seen on the VM: the SONAR_TOKEN was invalid (`api/authentication/validate` → `{"valid":false}`), and it was found only when a card reached the Sonar wait step (HTTP 401) after Build and a draft PR had already run.
Add `harness/lib/health.js` and wire it into `harness/dispatcher.js`:
- At harness start and then every hour (configurable `HEALTH_INTERVAL_MS`, default 3_600_000), check:
  - Sonar: `GET {sonar.baseUrl}/api/authentication/validate` with the token → must return `valid: true`.
  - GitHub: `GET https://api.github.com/repos/{owner}/{repo}` (repo from config.repoUrl) with GITHUB_TOKEN → 200 and `permissions.push === true`.
  - OpenCode: the cheapest authenticated call the existing OpenCode client offers (e.g. the models list); a 401/403 fails.
- Network errors / 5xx: retry with backoff, do not mark unhealthy for a single transient failure (e.g. unhealthy after 3 consecutive failed attempts within the check).
- On an auth failure: log `error health_check_failed {service, status}` (never the token), stop claiming new cards (the dispatcher idle loop skips `claim` while unhealthy; a card already running continues), and post one board event that the UI can show. If the board has no global events route, add `POST /api/harness/health` in `board/src/worker/routes/harness.js` (Bearer HARNESS_TOKEN, no lease) that stores the latest health status, and show it as a banner in the board UI; include board tests.
- Recheck every 5 minutes while unhealthy; when all pass again, log `health_check_recovered`, post the recovery, and resume claiming.
- Tests: fake servers for each service (valid, 401, transient 503 then OK); claim is skipped while unhealthy and resumes after recovery; secrets never appear in the run log.
