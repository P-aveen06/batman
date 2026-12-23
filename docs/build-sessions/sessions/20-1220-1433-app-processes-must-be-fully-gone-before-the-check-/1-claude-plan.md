<file path="/private/tmp/claude-501/s/299860166547/scratchpad/ci-fix-brief.md">
# Fix brief: app processes must be fully gone before the check runner resolves (CI failure on Linux)

Two tests in harness/test/checks.test.js (around lines 160 and 185) fail on the GitHub Linux runner: `process.kill(pid, 0)` still succeeds right after runChecks/withApp returns (AssertionError: Missing expected exception, expected { code: 'ESRCH' }). The likely cause is that stop resolves before the child has exited and been reaped (a zombie still answers kill 0), or that the app runs under a shell wrapper, so the real app pid is a grandchild.

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, reset). Leave every change uncommitted.
- Touch only: harness/lib/checks/app-runner.js, harness/lib/checks/index.js and harness/lib/checks/self-check.js (only if needed), harness/test/checks.test.js, harness/test/planner.test.js, and harness/test/fixtures/. Nothing else (never .env, board/, agent/, .github/, package files).
- No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, as in the repo. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- No time limit on agents. Deadlines on the app under test are fine.

## Changes
(a) Start the app without a shell: split startCmd into a command and args and spawn it directly (keep detached and the process group), so the app is the direct child.
(b) stop() must SIGTERM the group, then wait for the child's 'exit' event. If it hasn't exited within 2 s, SIGKILL the group and wait for 'exit' again. Only then resolve. This applies on every path: success, failure, ready timeout and callback throw.
(c) Tests: replace the immediate `assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })` with a helper that polls every 50 ms for up to 2 s until kill(pid, 0) throws ESRCH, then asserts it. Use the same helper wherever else the tests check that a pid is gone.

Finish with `npm run lint` and `npm test --workspace harness`, and report what you changed and the results.

</file>