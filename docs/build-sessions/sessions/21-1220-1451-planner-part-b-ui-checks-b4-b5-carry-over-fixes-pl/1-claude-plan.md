<file path="/private/tmp/claude-501/s/299860166547/scratchpad/part-b-brief.md">
# Tirion brief: Planner Part B — UI checks, B4/B5, carry-over fixes (planner-v6)
Repo: batman, on top of the uncommitted CI app-stop fix. Folders: harness/, evals/.

## Hard rules for Tirion
- No git writes in batman. Leave every change uncommitted.
- Touch only harness/agents/planner.js, harness/lib/brief.js, harness/lib/checks/*, harness/test/**, harness/package.json (only to add the dependency entry if npm did not), evals/planner/**. Never .env, board/, agent/, .github/, harness/lib/model.js.
- Only new dependency: playwright (already installed for you outside Tirion). Do not run npm install.
- No time limit on agents. Deadlines on the app under test and the browser are fine (below).
- Read the Omega and Playwright type definitions in node_modules before using an API; use names exactly as declared.
- No real model calls in tests.
- harness/lib/agent-run.js and the builder/shipper files belong to another in-progress slice. Do not edit them. Import shared helpers from agent-run.js where planner.js already does.

## 1. Carry-over fixes
(a) evals/planner/run.js stores the full plan (including rootCause) for every run in the results JSON.
(b) validateChecks rejects a string value inside bodyMatches or bodyEquals, and the text of a UI expectText step, unless it appears (case-insensitive substring) in the card title or description, or in an earlier step's request body, path, or UI fill value in the same check. Error: '<id> step <n>: "<value>" is not in the card or an earlier step; assert status and key names instead, or only text the card states.' It goes through runJson's single repair like other check errors. Pass the card text from runPlanner into validateChecks.

## 2. UI checks
- Check type "ui", same purpose rules (reproduces / regression).
- Steps: {action:"goto", path}, {action:"fill", label, value}, {action:"click", role, name}, {action:"expectText", text}, {action:"expectNoText", text}, {action:"reload"}. Locators: Playwright getByLabel, getByRole(role, {name}), getByText. path must be a local path starting with "/". Schema rejects unknown actions and extra keys.
- harness/lib/checks/ui-runner.js: one headless Chromium browser per check suite, a fresh browser context per check, against the fresh app process per check from app-runner (as today). Deadlines on the app under test: navigation 20 s, each expect 5 s. Close the context and browser in finally on every path.
- If Chromium is not installed, the runner returns a runner error per UI check ("Chromium not installed"), never a pass. Self-check treats it like other runner errors.
- Make the browser injectable (a launchBrowser option) so unit tests can use a small fake browser/page for coverage without Chromium. Add one real-Chromium integration test against the fixture app that skips with a clear message when Chromium is missing (GitHub CI has no Chromium; unit tests with the fake must keep new-code coverage above 80%).
- index.js / self-check.js: run "http" and "ui" checks through the same suite; results and events carry the type.
- brief.js shows UI steps readably.

## 3. Planner (planner-v6)
- PLANNER_VERSION "planner-v6".
- PLANNER_INSTRUCTIONS: replace the "needs a UI check" outOfScope line with one short line: use type "ui" only for behaviour visible on screen (list the actions), prefer "http" otherwise. Keep everything else unchanged.

## 4. Evals
- Reference fixes evals/planner/fixes/B4.patch (footer counts only todos not done) and B5.patch (remove the deleted todo from state after the API call). Write them in the prepared clone evals/planner/.cache/adc9976 with git diff, and reset with git checkout -- . between fixes (allowed in that clone only). Keep its tests passing.
- cases.json: remove requires:"ui" from B4 and B5; layer 2 now runs for them with the UI runner.
- The summary table and results show check types.

## 5. Tests
- the bodyMatches/expectText card-text rule: allowed from the card, allowed from an earlier step, rejected otherwise
- the UI schema: valid steps, unknown action, bad path
- ui-runner with the fake browser: pass, expect fail, missing element, context and browser closed on every path, the Chromium-missing error
- self-check with a UI check: a reproduces check that passes leads to a repair
- planner passes the card text to validation

## 6. Finish
npm run lint, npm test --workspace harness, git status --short.

</file>