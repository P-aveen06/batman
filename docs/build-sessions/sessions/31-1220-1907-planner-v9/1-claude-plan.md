<file path="/private/tmp/claude-501/s/299860166547/scratchpad/v9-brief.md">
# Fix brief: planner-v9
Repo: batman, on top of planner-v8 (committed or uncommitted; leave it as is).

## Hard rules
- No git writes in batman at all: never git add, commit, stash, reset, checkout, restore, tag or push. Leave every change uncommitted. The owner commits.
- Touch only harness/lib/checks/*.js, harness/agents/planner.js, evals/planner/scoring.js, evals/planner/run.js, and their tests (harness/test/checks.test.js, harness/test/planner.test.js, harness/test/ui-checks.test.js, harness/test/fixtures/). Never .env, board/, agent/, .github/, harness/lib/model.js.
- harness/lib/agent-run.js and the builder/shipper/gatekeeper files belong to other slices. Do not edit them.
- No new dependencies. Do not run npm install. Plain JavaScript, Node ESM, 4-space indent, double quotes. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- No time limit on agents. Deadlines on the app under test are fine. No real model calls in tests.

## Findings on the app-start flake (from diagnostics run before this pass)
In the v8 live eval, one layer-2 run (B1 repeat 3, baseline app, second check of the suite) failed with
"App exited before it was ready (0): Nightshift is listening on port 51633". The sample server
(server/src/index.js) only does createApp().listen(PORT) with a log line; it has no signal handlers and
no process.exit. So the process logged that it was listening, then exited with code 0 and no signal,
before the readiness probe (GET /api/todos on 127.0.0.1) got a 200.
Reproduction attempts with the current app-runner against the same sample checkout: 0 failures in
300 sequential withApp cycles, 100 runs (50 cycles x 2 parallel), 400 runs (8 parallel), 640 runs
(16 parallel under CPU load), and 300 + 200 app starts through runCheckSuite with eval-like suites
(two POST checks per suite, sequential and 2 in parallel). No port was handed out twice.
What the evidence rules out:
- A stray group kill from an earlier stop, or a kill of a reused pid: that would report a signal
  (SIGTERM/SIGKILL), not exit code 0.
- Port reuse or a port-0 probe race: the app would fail listen with EADDRINUSE and exit 1 without the
  "listening" line.
- The exit listener belonging to the wrong child: each launch() registers its own listeners on its own child.
Remaining weakness found by reading the code: freePort() probes only 127.0.0.1, but the app listens on
all interfaces (no host), so the probe does not prove the port is free on :: / 0.0.0.0. That can't explain
exit 0, but it is cheap to harden. The root cause of a clean exit after listen is not proven; treat it as
a rare transient and make the runner diagnose and survive it.

## Changes
(a) App start robustness and diagnostics:
  - When the app exits before it is ready, the error includes exit code, signal, pid, port, ms since spawn, and the app's stdout/stderr tail.
  - app-runner retries the start once (new port, new process) when the app exits before it is ready, and records that retry in the result (e.g. startRetries: 1). Every process is still stopped in finally.
  - freePort checks the chosen port is free on both 127.0.0.1 and the unspecified address the app will bind (skip the second check cleanly if the platform has no IPv6).
  - Add a regression test with the fixture app (e.g. a mode that logs "listening" and exits 0 on its first start only, using a marker file) showing the retry recovers and the retry is recorded; and that a second early exit is still a runner error.
(b) A runner error is not an assertion result. In self-check, retry a check once on a runner error before reporting it. In evals/planner/scoring.js, a layer-2 run whose checks end in a runner error after one retry is scored "inconclusive". The summary shows it separately and it counts as neither pass nor fail.
(c) If the plan sets needsHuman but still has acceptanceChecks on a bug card, run the self-check anyway. If a reproduces check does not reproduce, the repair error says: 'needsHuman is set, but UI and HTTP checks can create their own data (for example fill the input by its label, then click the add button). Write a check that creates its data and reproduces the problem, or keep needsHuman only if the card itself is unclear.' This shares the single repair.
(d) Add one example line to PLANNER_INSTRUCTIONS: a UI check that creates data, for example fill the input labelled New to-do with a value, click the Add button, then assert.
(e) PLANNER_VERSION = 'planner-v9'. Add tests for (a) to (c).

## Finish
Run npm run lint, then the Planner test files by name: cd harness && node --test test/checks.test.js test/planner.test.js test/tools.test.js test/ui-checks.test.js. Report what you changed and the results.

</file>