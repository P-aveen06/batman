# E2E fix 1: first real card run findings

Repo: this repository. Edit only `harness/jobs/build.js`, `harness/lib/run-log.js` (mirror set only), and their tests (`harness/test/jobs-build.test.js`, `harness/test/run-log.test.js`, `harness/test/dispatcher.test.js` if needed). No git writes. No new dependencies. All tests pass, `npm run lint` clean.

## Finding 1: Tirion asked to run `npm install` and the run died (fail-on-ask)
On the VM, build step `03-run-tirion` ended after 32 s with `exit_classification: permission_fail`: "non-interactive prompt requested permission ... NetCommand(npm install *)". The workspace clone had no `node_modules`, because the harness installs dependencies only later, in `04-check`. Tirion wanted to install them to run the tests.
Fix:
- In `01-prepare-branch`, after `prepareBranch`, run the app install command (`config.app.installCmd`, default `npm ci`) in the workspace as the harness user, outside Tirion, with the scrubbed `subprocessEnv()` (reuse the existing command runner in `harness/lib/job-checks.js` if it is exported, otherwise a small local `execFile` helper; output to a log file under `<workspace>/.nightshift/`, not to the run log). Install failure → the step throws with a short message (the job then reports failed). Skip the install when `node_modules` is already present and `package-lock.json` is unchanged since the last install (store the lockfile sha256 in `<workspace>/.nightshift/install.sha`), so re-runs and replays are cheap.
- When building the Tirion brief in `03-run-tirion` and `05-fix-if-needed`, append a section after the Planner's brief text: `## Environment\nDependencies are already installed (node_modules is present). Do not run npm install, npm ci, or any other network command; run the tests with the existing scripts.`
- Tests: the fake Tirion fixture can assert node_modules exists (create a fake install command via config in tests, e.g. `installCmd: "mkdir -p node_modules && touch node_modules/.installed"`); install is skipped on a second run with the same lockfile; install failure fails step 01; the brief passed to Tirion contains the Environment section.

## Finding 2: mirrored `card_moved` (and `paused`) events fail after the result
After posting the result, the dispatcher logs `card_moved` (and `paused`), and the run-log mirror posts it to the board events route. The board released the lease when it accepted the result, so the events route (which now requires a live lease epoch) answers 409. The run log shows a `warn card_moved {"reason":"mirror_failed"}` line on every card.
Fix: remove `card_moved` and `paused` from the set of mirrored (card-facing) events in `harness/lib/run-log.js`; the board's own result event already records the transition. Keep them in the run log. Update tests so no mirror call is made for these two events and no `mirror_failed` warn appears in the dispatcher happy path / hold path.

## Verify
`npm test --workspace harness`, `npm run lint`.

## Required test (added)
Add a test in `harness/test/jobs-build.test.js` that runs `01-prepare-branch` twice on the same workspace: the install command runs once on the first run (lockfile hash recorded in `.nightshift/install.sha`), is skipped on the second run with the same lockfile, and runs again after the lockfile content changes.
