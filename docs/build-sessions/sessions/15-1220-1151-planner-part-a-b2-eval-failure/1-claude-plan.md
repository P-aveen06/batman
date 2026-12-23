<file path="/private/tmp/claude-501/s/689229403711/scratchpad/tirion-b2-fix-brief.md">
# Tirion fix brief: Planner Part A (B2 eval failure)

Context: repo batman (base commit e6d6dd5). The Planner Part A work in harness/ and evals/planner/ is uncommitted; you are editing it in place. In the live eval, case B2 ("Prevent duplicate todo IDs") failed 2 of 3 times because the Planner wrote a step path as `/api/todos/${firstId}` or `/api/todos/$.firstId`. The check runner (harness/lib/checks/http-runner.js) only substitutes `{{name}}` placeholders filled from an earlier step's `capture`, so those paths returned 404 on both the buggy and the fixed app. The schema accepted them, and the instructions never state the syntax.

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, reset). Leave every change uncommitted.
- Touch only: harness/agents/planner.js, harness/lib/checks/schema.js, harness/lib/checks/http-runner.js (only if needed), evals/planner/run.js, and the matching tests in harness/test/. Nothing else (never .env, board/, agent/, .github/, package files).
- No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, as in the repo. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- Before using any Omega API, read its .d.ts in node_modules/@future-agi/omega-core/dist/ and use the names exactly as declared. Do not guess option names.
- No real model or network calls in tests. Use the scripted provider already used in harness/test/planner.test.js.

## Changes
(a) PLANNER_INSTRUCTIONS must state the capture syntax with one short example. A step may set `capture` {"name": "$.jsonPath"}, and later steps use it only as `{{name}}` in path or body (for example POST /api/todos, capture {"firstId": "$.id"}, then DELETE /api/todos/{{firstId}}). Template literals like `${x}`, bare `$.x` paths and invented ids are not allowed. Keep the instructions short.

(b) validateChecks in harness/lib/checks/schema.js must reject a step whose path or any string value in its body (at any depth) contains "${" or starts with "$.", and any `{{name}}` (in path or body) that no earlier step in the same check captured. The error must name the check id and the step (for example "AC1 step 3: ..."). In planner.js, an invalid check must count as a schema/output validation failure, so runJson's one repair turn receives the error message (find in the Omega .d.ts how runJson accepts an extra validator or how a validation failure is reported for repair; do not invent an option). Keep the existing behaviour on retries (attempt 2+ keeps checks frozen).

(c) Bump PLANNER_VERSION to "planner-v2".

(d) In evals/planner/run.js, add the time to result file names: `YYYY-MM-DD-HHmm-<plannerVersion>` (plus the existing `-no-map` suffix when used), for both the .json and the .events.jsonl, so a second run the same day doesn't overwrite the first.

(e) Add tests for (b): a `${x}` path, a `$.x` path, a `$.x`/`${x}` string in a body, an uncaptured `{{x}}`, and a valid capture chain (POST with capture, then DELETE using `{{name}}`). Also test that an invalid check from the scripted model leads to one repair turn whose input includes the validation error, and that a corrected reply then succeeds.

## Finish
Run `npm run lint` and `npm test --workspace harness`; both must pass. Then reply with: the files you changed, a short summary of each change, and the lint and test results.

</file>