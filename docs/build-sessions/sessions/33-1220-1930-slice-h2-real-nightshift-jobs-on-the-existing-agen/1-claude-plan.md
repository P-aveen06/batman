# Slice H2: real Nightshift jobs on the existing agents

Repo: this repository. H1 already added `harness/dispatcher.js`, `harness/jobs/index.js`, `harness/lib/{config,board-client,run-log,state,run-context}.js` and their tests. Read them first and build on them.
Create the new files listed below. You may edit the H1 files (`harness/jobs/index.js` to register the jobs, `harness/lib/config.js` for new settings, `harness/dispatcher.js` only for the "failed outcome" mapping below).
Do NOT modify: `harness/agents/*`, existing `harness/lib/*` files other than the H1 ones above, `harness/tools/*`, `evals/*` (including `evals/gatekeeper/make-prs.js`), `harness/lib/sonar-client.js`, `board/*`. Several have uncommitted changes from other work; leave them byte-for-byte as they are.

## Rules
- No git writes in THIS repository (no commit, stash, checkout, reset, add, push). The harness code you write runs git in its own workspace clones and in temp repos created by tests; that is fine.
- No new dependencies. Node built-ins + `@future-agi/omega-core` + the existing harness modules.
- Never put a token in argv, a URL, a log line, an error message or a thrown error. GitHub token goes to git via `GIT_ASKPASS` (a small script written 0700 into the data dir that echoes `$NIGHTSHIFT_GIT_TOKEN`), and to the GitHub REST/GraphQL API via the `Authorization` header only. Child processes (Tirion, npm, the app) get an env with `SONAR_TOKEN`, `OPENCODE_API_KEY`, `GITHUB_TOKEN`, `GH_TOKEN`, `HARNESS_TOKEN`, `NIGHTSHIFT_GIT_TOKEN` removed (pattern: `subprocessEnv` in `evals/gatekeeper/make-prs.js`; copy the idea, do not import it).
- Keep every existing test passing. `npm run lint` (ESLint + sonarjs recommended) must be clean: small functions, low cognitive complexity.
- Tests: no network beyond 127.0.0.1. Fake agents, a fake Tirion shell script, a local bare git remote (`git init --bare` in a temp dir), fake GitHub and Sonar HTTP servers on 127.0.0.1. Total runtime well under 90 s.

## Existing APIs to import (exact signatures)
- `runPlanner({ card, repoDir, attempt, previous, provider, onEvent, limits, selfCheck })` from `harness/agents/planner.js` → `{ plan, brief, acceptanceChecks, selfCheck, usage, turns, toolCalls, stopReason, plannerVersion }`; throws on hard failure. `plan.needsHuman` is `{ value, reason }`. For attempt > 1, `previous` must contain `acceptanceChecks` (the frozen checks from the board card).
- `runBuilder({ card, plan, repoDir, startCommit, headCommit, checks: { pass, failures }, tirionSummary, provider, onEvent, limits, secretScan })` from `harness/agents/builder.js` → `{ remarks, planSteps, risks, confidence, codeFlags, diffFacts, usage, fallback, builderVersion }`.
- `runFixBrief({ card, plan, remarks, attempt, maxAttempts, previousBrief, findingsResult, diffStat, repoDir, sonar, cacheDir, provider, onEvent, limits })` from `harness/agents/gatekeeper.js` → `{ status: "ok", brief, markdown, ... }` or `{ status: "failed", reason }`.
- `judgeReviewCheck({ check, card, remarks, diff, provider, onEvent })` → `{ result: "pass"|"fail"|"uncertain", detail? }` (for checks of type review, if any).
- `runShipper({ card, plan, remarks, commits, diffFacts: { diffStat }, facts: { checks, gate: { status }, tokensByAgent }, provider, onEvent, limits })` → `{ title, summary, changes, reviewFocus, body, fallback, ... }` (has its own fallback title).
- `decideValidation({ checks, testsPass, gate, findingsResult, fixBrief, sonarReported })` and `needsFixBrief(input)` from `harness/lib/decide.js` → `{ verdict: "green"|"red"|"needs_you"|"failed", usesTry, reasons, feedback }`.
- `collectFindings({ sonar, pr, repoDir, checks, tests, previousFindings })` from `harness/lib/findings.js`.
- `createSonarClient({ token, organization, projectKey })` from `harness/lib/sonar-client.js` (gate, issues, hotspots, measures, ...).
- `runCheckSuite(checks, appConfig)` from `harness/lib/checks/index.js` (`appConfig`: `{ repoDir, installCmd, buildCmd, startCmd, readyPath, requestTimeoutMs }`) → `{ results, buildFailed, appError }`.
- `collectDiffFacts`, `resolveRange`, `git` from `harness/lib/diff-facts.js` / `harness/lib/git-range.js`.
- Agent `onEvent` events: `model_call` (turn, model, inputTokens, cacheReadInputTokens, outputTokens, reasoningTokens, durationMs), `tool_call`, `limit_hit`, `<agent>_done` (usage, turns, toolCalls, stopReason). Map each to a run-log line (`model_call` → tokens {in,out,cached,reasoning} + model; `tool_call`; `limit_hit`) and log the step's token total on `step_succeeded`. Also: if an agent's `toolCalls` equals its `maxToolCalls`, log `limit_hit` with `limit: "tool_calls"` (Omega ends such runs silently).

## New files

### harness/lib/tirion.js
`runTirion({ workspace, briefText, resultFile, alias, signal, config, log })` on this pattern (proven in a spike):
- If `<workspace>/.nightshift/tirion.pgid` exists and that group is alive (`process.kill(-pgid, 0)`), SIGKILL the group and log it; delete the file. Export this as `reapStaleTirion(workspace, log)` too.
- Spawn `config.tirion.bin` with `['-C', workspace, '--mode', 'build', '--access', 'workspace', '--build-provider-profile', profile, '--build-base-model', model, '--reasoning-effort', reasoning, '--prompt-permission-mode', 'fail-on-ask', '--session-id', alias, '--format', 'result-json', '--result-file', resultFile, '--timeout', String(timeoutSeconds), '-q', '-p', '-']`, `detached: true`, stdin = briefText, stdout/stderr to files next to resultFile. `alias` must match `/^[A-Za-z0-9-]+$/`.
- If `config.tirion.runAs` is set, run as `sudo -n -u <runAs> -H <bin> ...args` instead.
- Write the child pid (the group id) to `<workspace>/.nightshift/tirion.pgid` with fsync right after spawn; remove it after exit.
- On `signal` abort (lease lost only; hold does not kill Tirion — the step finishes): SIGTERM the group, then SIGKILL after 10 s.
- Time the run yourself (no duration in result-json). Parse the result file: `exit_classification`, `outcome.status`, `final_text`, `usage.turn`, `usage.session`, `provider_requests.length`. Log one `tirion_run` line with duration_ms, tokens from `usage.session`, exit info.
- Return `{ ok, seconds, finalText, usage, exitClassification }`. `ok` is exit code 0 and `exit_classification === "success"`.

### harness/lib/git.js
Functions taking `repoDir` (the card workspace) and running git with `execFile` (no shell) and the scrubbed env:
- `ensureClone({ repoUrl, workspace, askpass })`: clone if missing, else `fetch origin --prune`.
- `prepareBranch({ workspace, cardId, attempt })`: branch `agent/task-<id>`. Attempt 1: `checkout -B agent/task-<id> origin/main`. Later attempts: checkout the existing local branch, or create it from `origin/agent/task-<id>` if only the remote has it. Returns `{ branch, startCommit }` (HEAD at this point).
- `commitStep({ workspace, stepId, message })`: `add -A`, commit with author `nightshift-harness <harness@localhost>`, message + blank line + trailer `Nightshift-Step: <stepId>`. Returns the sha, or null if nothing changed.
- `findTrailerCommit({ workspace, startCommit, stepId })`: newest commit in `startCommit..HEAD` whose message has the exact trailer line.
- `resetTo({ workspace, sha })`: `reset --hard sha` + `clean -fd` (keep `.nightshift/` via `-e .nightshift`).
- `pushBranch({ workspace, branch, expectedRemoteSha, askpass, allowedRepo })`: refuse unless `branch` starts with `agent/` and `origin` URL equals `allowedRepo`; `push --force-with-lease=refs/heads/<branch>:<expected or empty> origin HEAD:refs/heads/<branch>`. Token only via `GIT_ASKPASS`, `GIT_TERMINAL_PROMPT=0`.
- `commitsSince({ workspace, startCommit })` → `[{ sha, subject }]`.

### harness/lib/github.js
`createGitHub({ token, repo: "owner/name", fetch, apiUrl = "https://api.github.com" })` with REST + GraphQL over `fetch`:
- `findPull({ branch })` → open PR for `head=<owner>:<branch>` or null.
- `openDraftPull({ branch, base, title, body })`.
- `updatePull({ number, title, body })`.
- `markReady({ number })`: read the PR (`draft`, `node_id`); if already not draft, return; else GraphQL `mutation { markPullRequestReadyForReview(input:{pullRequestId:$id}) { pullRequest { isDraft } } }`.
- Errors carry status and the API message, never the token.

### harness/lib/sonar-wait.js
`waitForAnalysis({ sonarFetch or token, projectKey, pr, sha, intervalMs = 30000, timeoutMs = 1800000, sleep, clock, log })`:
- Poll `api/project_pull_requests/list?project=<key>`; done when the entry for `pr` has `commit.sha === sha` and a `status.qualityGateStatus`. Fallback: `api/ce/component?component=<key>&pullRequest=<pr>` with `current.status === "SUCCESS"` and `current.revision === sha`.
- 404, 429, 5xx and network errors are retried on the next poll; other 4xx throw.
- Timeout → throw `AnalysisTimeoutError` (exported). Base URL `https://sonarqube.us` (configurable).

### harness/lib/artifacts.js
Per-card, per-attempt JSON artifacts so jobs can hand data to each other: `<dataDir>/state/artifacts/card-<id>/<threadId>/<name>.json` (atomic writes; see requirement e). Names used: `plan`, `remarks`, `checks`, `tokens` (per-agent totals), `findings`, `fix-brief`, `pr`.

### harness/lib/agent-events.js
`agentEventLogger(log, { step })` → the `onEvent` callback for agents, mapping events to run-log lines as described above, and accumulating the step's token totals (`totals()`).

### harness/jobs/build.js (`VERSION = 1`, `STEPS` as below)
Entrypoint input `{ card, lease, threadId }`; workspace from `runContext()`.
- `01-prepare-branch`: `ensureClone`, `prepareBranch`; save `startCommit` in the attempt manifest (state.writeManifest) and return `{ branch, startCommit }`.
- `02-plan`: `runPlanner({ card, repoDir, attempt, previous })`, where for attempt > 1 `previous = { acceptanceChecks: card.acceptance_checks, fixBrief: <previous attempt's fix-brief artifact markdown>, findings: <previous findings artifact> }`. If it throws, or `plan.needsHuman.value` is true → the job returns `{ outcome: "failed", remarks: <reason> }`. On attempt 1, `board.saveAcceptanceChecks(card.id, leaseEpoch, plan.acceptanceChecks, key)`. Save `plan` artifact.
- `03-run-tirion`: if `findTrailerCommit(..., "03-run-tirion")` exists, return it (skip). Else `reapStaleTirion`, `resetTo(startCommit)`, `runTirion` with the Planner's `brief`, then `commitStep`. Tirion not ok → throw (failed).
- `04-check`: outside Tirion, run the repo install (`config.app.installCmd`, default `npm ci`) then `npm test` (capture output to a log file), then `runCheckSuite(plan.acceptanceChecks, appConfig)`. Return `{ pass, failures }` (failures: short text of failing tests/checks, max 4 KB).
- `05-fix-if-needed`: if pass → `"skipped"`. Else trailer-skip as in 03, Tirion again with a brief = Planner brief + "## Failures to fix" + failures, commit, re-run 04's checks once (inside this step) and return the new `{ pass, failures }`.
- `06-remarks`: `runBuilder(...)` with `tirionSummary` = Tirion's finalText(s); save `remarks` and `tokens` artifacts. Return `{ outcome: "done", remarks: builder.remarks, branch }`.
- `onRestart({ manifest, workspace })`: `resetTo(manifest.startCommit)`.

### harness/jobs/validation.js (`VERSION = 1`)
- `01-e2e-check`: on the branch head: install, `npm test`, `runCheckSuite(card.acceptance_checks)`; review-type checks (if any) via `judgeReviewCheck`. Save `checks` artifact.
- `02-push`: `pushBranch`. Return the pushed sha.
- `03-draft-pr`: `findPull` first; else `openDraftPull` with title `[Nightshift] <card title>` and the Builder remarks as body. Return `{ number, url }`; save `pr` artifact.
- `04-wait-analysis`: `waitForAnalysis` for the pushed sha. Timeout → job returns `{ outcome: "failed", remarks: "Sonar did not report an analysis within 30 minutes" }` (failed, not red).
- `05-read-gate`: `sonar.gate(pr)`.
- `06-findings`: `collectFindings({ sonar, pr, repoDir, checks, tests, previousFindings })`; save artifact.
- `07-fix-brief`: only if `await needsFixBrief({...})` → `runFixBrief(...)`; save artifact (markdown). Else `"skipped"`.
- `08-decide`: `decideValidation(...)` (pure code, uses verifyAcceptance). green → `{ outcome: "done", branch, pr_url, pr_number, remarks }`; red → `{ outcome: "red", remarks: reasons }`; needs_you / failed → `{ outcome: "failed", remarks: reasons.join("; ") }`.

### harness/jobs/ship.js (`VERSION = 1`)
- `01-write-pr`: `runShipper(...)` with commits from `commitsSince`, `diffFacts` from the build's remarks artifact, `facts = { checks, gate, tokensByAgent }` from artifacts; `updatePull` with title/body (the Shipper's fallback title applies when it falls back).
- `02-ready-pr`: `markReady` (idempotent).
- `03-post-link`: board event `{ kind: "pr_ready", summary: "PR ready: <url>", details: { pr_url, pr_number } }`; return `{ outcome: "done", pr_url, pr_number, branch }`.

### Dispatcher change
Let a job resolve `{ outcome: "failed", remarks }` and post it as `failed` (H1 maps only done/red; keep everything else as is).

### Config additions (harness/lib/config.js)
`repoUrl` (`HARNESS_REPO_URL`, default `https://github.com/P-aveen06/nightshift-todo-app`), `repo` (`owner/name` derived), `githubToken` (`GITHUB_TOKEN`, optional at load, required by validation/ship), `sonar: { token: SONAR_TOKEN, organization: SONAR_ORGANIZATION, projectKey: SONAR_PROJECT_KEY, baseUrl }`, `app: { installCmd, testCmd, buildCmd, startCmd, readyPath }` with env overrides and defaults suitable for the sample repo (`npm ci`, `npm test`, `npm run build --workspace web`, `npm start --workspace server`, `/`), `sonarPoll: { intervalMs, timeoutMs }`.

## Additional requirements (reviewed design)
a. `04-wait-analysis` can run up to 30 min, so it must honour hold and shutdown: read the workflow signal (`getWorkflowContext().signal` from `@future-agi/omega-core`, falling back to `runContext().holdSignal`) and pass it to `waitForAnalysis` so polling (and the sleep between polls) stops when it aborts; the step then rejects, the journal records it as not finished, and the next invoke polls again (safe: the step only reads). No other step does this; Tirion steps always run to completion on hold.
b. A red result: post the findings checklist (one line per finding: `- [ ] F1 <source> <file:line> <message>`, max 4 KB) as the result `remarks`. The fix brief markdown goes in the `fix-brief` artifact for the next Build attempt's Planner.
c. Idempotency: `02-push` uses `--force-with-lease` and is a no-op when `git ls-remote origin refs/heads/<branch>` already equals HEAD; `03-draft-pr` finds an existing open PR for the branch first; ship `02-ready-pr` is a no-op when the PR is not a draft; every board event and result uses the deterministic key from `idempotencyKey(...)`.
d. Version restart from H1 applies to the real jobs: each exports `VERSION = 1` and `STEPS`, and the dispatcher's step-list fingerprint check covers them.
e. Artifacts are keyed per threadId, not per attempt number: `<dataDir>/state/artifacts/card-<id>/<threadId>/<name>.json` (e.g. `build-2`, `build-2.r1`), so a version restart never mixes files. Cross-job reads (validation reading build's plan/remarks, the next build attempt reading validation's fix brief) pick the latest threadId for the relevant job and attempt; add a helper `latestThread(cardId, job, attempt)`.
f. Each step logs its token total on `step_succeeded`, every agent `model_call`/`tool_call`, and `limit_hit`. Silent-stop check: when an agent result's `toolCalls >= limits.maxToolCalls` (and maxToolCalls > 0), log a `limit_hit` warn with `limit: "tool_calls"`. Test this with a fake agent.

## Tests
- `harness/test/fixtures/fake-tirion.sh`: reads stdin, honours `-C` and `--result-file`, writes a file into the repo, writes a success result-json (switch to failure / sleep via env vars).
- `tirion.test.js`: success parsing + tirion_run line; stale pgid reaped; abort kills the group; runAs builds the sudo argv (assert args only, don't run sudo).
- `git.test.js` with a temp bare remote: branch on attempt 1 from origin/main, kept on attempt 2; trailer commit found; reset keeps `.nightshift/`; push refuses a non-`agent/` branch and a foreign origin; askpass used and the token never appears in argv (inspect via a stub) .
- `github.test.js`, `sonar-wait.test.js` against fake servers (find-or-open idempotent; markReady no-op when already ready; analysis found via pull list, via ce fallback, timeout error, 5xx retried).
- `jobs-build.test.js`, `jobs-validation.test.js`, `jobs-ship.test.js`: fake agents injected (make every job accept an `agents` override object, defaulting to the real imports), fake Tirion, bare remote, fake GitHub/Sonar, fake board: happy paths; Planner needsHuman → failed; trailer skip after a crash between commit and journal; validation red produces a fix brief; analysis timeout → failed; ship marks ready and posts the link.
- Every test asserts the run-log lines parse, and that no line contains the fake token values.
Aim for >= 80% line coverage on the new files.

## Verify before you finish
- `npm test --workspace harness`
- `npm run lint`
Report files created/changed and test counts.
