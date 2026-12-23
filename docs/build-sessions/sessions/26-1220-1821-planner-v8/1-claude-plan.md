<file path="/private/tmp/claude-501/s/299860166547/scratchpad/v8-brief.md">
# Fix brief: planner-v8
Repo: batman (clean tree at 32a2218, planner-v7 committed).

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, reset). Leave every change uncommitted.
- Touch only harness/agents/planner.js, harness/lib/checks/schema.js and their tests (harness/test/checks.test.js, harness/test/planner.test.js). Never .env, board/, agent/, .github/, harness/lib/model.js.
- harness/lib/agent-run.js and the builder/shipper/gatekeeper files belong to other slices. Do not edit them.
- No new dependencies. Do not run npm install. Plain JavaScript, Node ESM, 4-space indent, double quotes. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- No time limit on agents. No real model calls in tests.

## Changes
(a) Card-text rule: before checking a string from HTTP bodyMatches/bodyEquals, remove every {{name}} placeholder whose name was captured in an earlier step of the same check. Then check only what is left after trimming. If nothing is left, the value passes. An uncaptured {{name}} is still rejected by the existing capture rule. Add tests for '{{secondId}}' (passes), 'Todo {{id}}' (checks 'Todo'), and an uncaptured placeholder (still rejected).
(b) Add one short line to PLANNER_INSTRUCTIONS, next to the empty-app line: creating the data a check needs through the UI or API you found in the code is expected; missing seed data is never a reason for needsHuman.
(c) PLANNER_VERSION = 'planner-v8'.

## Finish
Run npm run lint, then the Planner test files by name: cd harness && node --test test/checks.test.js test/planner.test.js test/tools.test.js test/ui-checks.test.js. Report what you changed and the results.

</file>