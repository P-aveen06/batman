<file path="/private/tmp/claude-501/s/689229403711/scratchpad/tirion-v4-brief.md">
# Tirion fix brief: planner-v4 (self-check and partial match)

Context: repo batman (base commit e6d6dd5). The Planner work in harness/ and evals/planner/ is uncommitted (currently planner-v3); you are editing it in place. In the live eval, case B2 ("Prevent duplicate todo IDs") still failed 2 of 3 runs with valid syntax but wrong checks: (1) `bodyEquals: {"id": 2}` was used as a partial match, but bodyEquals compares the whole body, so it failed on both the buggy and fixed app; (2) a check deleted the only todo before creating new ones, which does not trigger the bug, so it passed on today's (buggy) code and reproduced nothing. This change adds a partial body match and makes the Planner check its own acceptance checks against today's app before it finishes.

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, reset). Leave every change uncommitted.
- Touch only: harness/agents/planner.js, harness/lib/checks/*.js, harness/lib/brief.js (only for showing the purpose in renderBrief), evals/planner/run.js, evals/planner/scoring.js, evals/planner/README.md, and tests in harness/test/ (including harness/test/fixtures/ if the fixture app needs a route). Nothing else (never .env, board/, agent/, .github/, package files).
- No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, as in the repo. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- Read the Omega .d.ts in node_modules/@future-agi/omega-core/dist/ before using any option, and use the names exactly as declared there. Do not guess option names.
- No real model or network calls in tests. Use the scripted provider already used in harness/test/planner.test.js and the local fixture app (harness/test/fixtures/check-app.js) on 127.0.0.1.
- No time limits or deadlines anywhere in the Planner or self-check (owner's rule). App processes must always be killed, as app-runner already does.

## Changes
(a) Check purpose. Each acceptance check gets a required field `purpose`: "reproduces" (it must FAIL on today's code and pass once the card is done) or "regression" (it must PASS both before and after). Every plan with checks needs at least one "reproduces" check. Update the schema, validateChecks, renderBrief (show the purpose) and the instructions.

(b) Partial match. Add `expect.bodyMatches`. Objects match when every expected key matches (deep, recursive). Arrays must have the same length, and each element must match the same way. Primitives use strict equality. `bodyEquals` stays a whole-body exact match. The instructions must say so in one line: prefer status + bodyHas or bodyMatches; use bodyEquals only for a whole body the card states word for word. (Replace the existing v3 line about bodyEquals rather than adding a second one; keep the instructions short because they are cached.)

(c) Self-check inside runPlanner. New option `selfCheck: { appDir, appConfig }`. If it is absent (unit tests), skip and report `selfCheck: { status: "skipped" }`. Otherwise, after a schema-valid plan on attempt 1, plain code builds the app at appDir once (reuse app-runner's build cache) and runs every check on today's code:
   - A "reproduces" check that PASSES gives the error "<id> passes on current code, so it does not reproduce the problem", plus a one-line summary of the responses.
   - A "regression" check that FAILS gives the error "<id> is a regression check but fails on current code: <failing step and actual status/body summary>".
   - If there are errors, give the model ONE self-check repair. Preferred route: if Omega's structured output validation supports an async validator (check the standardSchema / OmegaStructuredOutputSpec types in framework.d.ts), plug the self-check in there so it uses runJson's repair. Otherwise make one follow-up structured call that carries the original input, the previous plan JSON and the errors, under the same tool and token budgets (the shared ledger) and the same output schema.
   - At most 1 self-check repair. After it, run the self-check once more and return the plan with `selfCheck: { status: "passed" | "failed", rounds, results }`. Never loop further.
   - Skip the self-check on attempt 2+ (the checks are frozen) and when needsHuman is true.
   - Emit an event `self_check` with round, per-check outcome, durationMs, and the build/start time.
   - In your final reply, state which route you used (async validator in runJson, or a follow-up call) and why.

(d) Bump PLANNER_VERSION to "planner-v4".

(e) Evals. run.js passes selfCheck with the adc9976 checkout and the sample app config (the baseline app object prepareSample returns). scoring.js layer 2 now requires every "reproduces" check to fail on adc9976 and pass on the fixed app, every "regression" check to pass on both, and at least one "reproduces" check. The results record stores selfCheck status and rounds. The summary table gets a self-check column (passed / repaired / failed). Update evals/planner/README.md to describe purpose, bodyMatches and the self-check briefly.

(f) Tests: bodyMatches (nested object, array length, primitives); purpose rules in the schema; self-check with the fixture app covering: a reproduces check that passes, leading to a repair; a regression check that fails, leading to a repair; a still-failing check after 1 repair, leading to status failed with no third call; skipped when absent, on attempt 2, or with needsHuman; and that the app is killed every time.

## Finish
Run `npm run lint` and `npm test --workspace harness`; both must pass. Then reply with: the files you changed, a short summary of each change, which self-check route you used and why, and the lint and test results.

</file>