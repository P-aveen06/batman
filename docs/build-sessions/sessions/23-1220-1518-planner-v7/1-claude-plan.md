<file path="/private/tmp/claude-501/s/299860166547/scratchpad/v7-brief.md">
# Fix brief: planner-v7
Repo: batman, on top of the uncommitted Part B (planner-v6) and CI-fix work.

## Hard rules (as in Part B)
- No git writes in batman. Leave every change uncommitted.
- Touch only harness/agents/planner.js, harness/lib/checks/schema.js, harness/lib/checks/self-check.js, and their tests (harness/test/checks.test.js, harness/test/planner.test.js, harness/test/ui-checks.test.js, harness/test/fixtures/ if needed). Never .env, board/, agent/, .github/, harness/lib/model.js.
- harness/lib/agent-run.js and the builder/shipper/gatekeeper files belong to other in-progress slices. Do not edit them. Import shared helpers from agent-run.js where planner.js already does.
- No new dependencies. Do not run npm install. Plain JavaScript, Node ESM, 4-space indent, double quotes. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- No time limit on agents. Deadlines on the app under test and the browser are fine.
- No real model calls in tests.

## Changes
(a) The card-text rule in validateChecks applies only to string values in HTTP bodyMatches/bodyEquals. UI expectText and expectNoText are exempt. Update the tests to match.
(b) Add one short line to PLANNER_INSTRUCTIONS: each check runs on a fresh copy of the app that starts with no data, so a check must create any data it needs in its own earlier steps. Never use names or data from the repo's tests or fixtures.
(c) Self-check error messages for a check that could not find an element or failed on missing data end with: 'Note: each check starts on a fresh app with no data.'
(d) PLANNER_VERSION = 'planner-v7'.

## Finish
Run npm run lint, then the Planner test files by name: cd harness && node --test test/checks.test.js test/planner.test.js test/tools.test.js test/ui-checks.test.js. Report what you changed and the results.

</file>