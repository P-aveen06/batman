# E2E fix 2b+2c: health check and app environment

Part A of harness-e2e-fix2 is already done in the working tree; keep it. Paveen approved Part B at 2026-12-21T05:06Z. Implement Part B (below) and the fix 2c (below) in one pass. No git writes. All harness and board tests pass, `npm run lint` clean.

## Part B: credential health check (added 2026-12-21)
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


Seen on the VM: validation of B1 failed with `sh: 1: vite: not found` (web build) for both acceptance checks; Gatekeeper said "needs human: missing-dependencies environment issue". Cause: the systemd unit sets `Environment=NODE_ENV=production` for the harness (correct for the harness itself), and the app install (`npm ci`) inherits it through `subprocessEnv()`, so npm omits devDependencies (vite, eslint, test tools) and `node_modules/.bin` does not exist.

Fix (edit only `harness/lib/config.js` and/or `harness/jobs/build.js`, `harness/lib/job-checks.js`, and their tests; no git writes):
- Commands that run the *target app* (install, test, build, start, and the checks child process) must run with an app environment: `subprocessEnv()` minus `NODE_ENV` (and minus any `npm_config_omit` / `npm_config_production`), so `npm ci` installs devDependencies. Add an `appEnv()` helper next to `subprocessEnv()` and use it in `installDependencies` (build.js) and in job-checks' `runCommand` / worker. Tirion's own env is unchanged.
- Tests: with `NODE_ENV=production` in the harness env, the install/test commands see no `NODE_ENV` (assert via a fake command that writes `env` to a file); secrets are still scrubbed.
Verify: `HOME=$(mktemp -d) GIT_CONFIG_NOSYSTEM=1 npm test --workspace harness`, `npm run lint`.
