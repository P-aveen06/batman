<file path="/private/tmp/claude-501/s/689229403711/scratchpad/tirion-v5-brief.md">
# Tirion fix brief: planner-v5 (bodyHas key rule and app deadlines)

Context: repo batman (base commit e6d6dd5). The Planner work in harness/ and evals/planner/ is uncommitted (currently planner-v4); you are editing it in place. In the v4 eval, case B3 failed 3/3 because the Planner wrote `bodyHas: ["Todo not found"]` (a value, not a key), so the check failed on the fixed app too. Separately, the v4 self-check runs the app under test with no ready deadline and no request timeout, so a hung app would hang the Planner.

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, reset). Leave every change uncommitted.
- Touch only: harness/agents/planner.js, harness/lib/checks/*.js, evals/planner/run.js, evals/planner/scoring.js, evals/planner/README.md, and the tests and fixtures in harness/test/. Nothing else (never .env, board/, agent/, .github/, package files).
- Do NOT change the PLANNER_INSTRUCTIONS text in this pass (we change one thing at a time).
- No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, as in the repo. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- Read the Omega .d.ts in node_modules/@future-agi/omega-core/dist/ before using any option, and use the names exactly as declared there.
- No real model or network calls in tests. Use the scripted provider and the local fixture app on 127.0.0.1.

## Changes
(a) Key rule. In the check schema, every `expect.bodyHas` item must be a top-level key name matching ^[A-Za-z_][A-Za-z0-9_-]*$. Add a schema `description` on bodyHas saying 'top-level key names only, e.g. "error"; use bodyMatches to assert a value'. validateChecks must reject a non-matching item with this error: '<id> step <n>: bodyHas lists key names like "error", not values; "<item>" is not a key name. Use bodyMatches only for a value the card states word for word.' (Make sure this message is what reaches the model, not a generic JSON-schema pattern error: if the JSON schema pattern would reject the item first with a generic message, do the key check in validateChecks instead and keep the schema to the description, or otherwise make sure the repair prompt carries this exact text.) Like other check errors, it goes through runJson's single repair.

(b) App deadlines for the self-check (they apply to the app under test, not to an agent). The ready deadline is 20 s (readyTimeoutMs 20000) and each request has a 5 s timeout, in the self-check and anywhere else the runner starts the app. If the app doesn't become ready, kill its process group and set selfCheck.status to "app_failed" with the reason. Don't trigger a repair, and return the plan unchanged. A request that times out is a runner error for that check (the existing 'could not verify reproduction' path). The kill in finally must run in every case, including timeouts. Keep build/install commands without a deadline for now.

(c) PLANNER_VERSION becomes "planner-v5". The eval summary and results show the "app_failed" self-check status.

(d) Observability for check repairs: when the check validator (validateChecks or the self-check) returns issues, emit an event `check_rejected` with round, the issue messages, and the rejected acceptanceChecks, so an eval can show the before and after check of a repair. The final checks are already stored in results.

(e) Tests: bodyHas key pattern (valid key, a value with spaces, a dotted path rejected), the repair message text (the scripted model's repair prompt contains it, and the check_rejected event is emitted), the ready deadline (a fixture that never listens leads to app_failed, the pid is gone, and the plan is returned), and a request timeout (a fixture that hangs a request leads to a runner error and the pid is gone). Make tests use short deadlines through an option so the suite stays fast.

## Finish
Run `npm run lint` and `npm test --workspace harness`; both must pass. Then reply with: the files you changed, a short summary of each change, and the lint and test results.

</file>