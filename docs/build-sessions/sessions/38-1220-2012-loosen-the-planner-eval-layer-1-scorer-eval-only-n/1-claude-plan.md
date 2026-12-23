<file path="/private/tmp/claude-501/s/299860166547/scratchpad/scorer-brief.md">
# Brief: loosen the Planner eval layer-1 scorer (eval only, no agent change)

## Problem
evals/planner/scoring.js layer 1 marks rootCause false unless the rootCause file also appears in plan files. B3 has two accepted locations (server/src/store.js:20 and server/src/routes/todos.js:33). B3 repeat 3 in evals/planner/results/2026-12-20-1918-planner-v9.json named store.js 18-20 (correct) but fixed routes/todos.js (accepted) and was scored a fail.

## Change (evals/planner/ and its tests only)
1. Layer 1 rootCause passes when the rootCause file + lines (±3) match ANY expected location of the case; separately, files must contain ANY expected location's file. They need not be the same location.
2. Keep every other layer-1 rule unchanged.
3. Add a --rescore <results.json> option to evals/planner/run.js (or a separate evals/planner/rescore.js) that re-applies layer-1 scoring to the stored plans with NO model calls and no sample/app setup, writes <name>-rescored.json next to the input, and copies layer 2/3 as stored. Recompute each run's and case's passed from the rescored layer 1 and the stored layer 2 (inconclusive layer 2 stays inconclusive).
4. Tests (in harness/test/planner.test.js, where scorePlan is already tested): B3 store.js rootCause + routes fix = pass; rootCause in an unrelated file = fail; files missing all expected files = fail; plus a rescore test on a small in-memory or temp results file.

## Hard rules
- Do not touch harness/agents/planner.js or harness/lib/checks/**.
- No git writes at all: never git add, commit, stash, reset, checkout, restore, tag or push. Leave every change uncommitted. The owner commits.
- Never read or print .env. No new dependencies; do not run npm install.
- No time limits on agents. No real model calls in tests.
- Plain JavaScript, Node ESM, 4-space indent, double quotes. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- The disk is nearly full: do not create large temporary copies.

## Finish
Run npm run lint, then: cd harness && node --test test/planner.test.js test/checks.test.js. Report what you changed and the results.

</file>