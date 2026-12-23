<file path="/private/tmp/claude-501/s/689229403711/scratchpad/tirion-b3-fix-brief.md">
# Tirion fix brief: planner-v3 (B3 eval miss)

Context: repo batman (base commit e6d6dd5). The Planner work in harness/ and evals/planner/ is uncommitted (currently planner-v2); you are editing it in place. In the live eval, case B3 ("Return 404 when updating a missing todo") failed once because the Planner wrote `PATCH /todos/42` without the `/api` prefix (the sample app mounts the router with `app.use("/api/todos", ...)` in server/src/app.js, which the Planner never looked at) and used an exact `bodyEquals` for a guessed error body. The results JSON did not store the Planner's acceptanceChecks, so the exact check could not be inspected afterwards.

## Hard rules
- No git writes (add, commit, push, tag, stash, checkout, reset). Leave every change uncommitted.
- Touch only: harness/agents/planner.js, evals/planner/run.js (and evals/planner/scoring.js only if needed), and their tests in harness/test/. Nothing else (never .env, board/, agent/, .github/, package files).
- No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, as in the repo. Must stay clean for eslint-plugin-sonarjs recommended rules (npm run lint).
- No real model or network calls in tests. Use the scripted provider already used in harness/test/planner.test.js.

## Changes
(a) PLANNER_INSTRUCTIONS: add at most two short lines. First: before writing an http check, confirm the full URL path the app really serves; routers may be mounted under a prefix, so use search_code to find where they are mounted (e.g. app.use) if you have not seen it. Second: for error responses check `status` and `bodyHas` keys; use `bodyEquals` only for values the card states word for word. Keep the instructions otherwise unchanged and short, because they are cached.

(b) Bump PLANNER_VERSION to "planner-v3".

(c) evals/planner/run.js: store each run's full acceptanceChecks (as returned by the Planner) in the results JSON next to the step results (for example `acceptanceChecks` on each run record; null when the Planner failed), so a failed check can be inspected later. If it helps testing, export a small pure helper that builds the run record.

(d) Tests: assert the new instruction lines exist and that the results record includes acceptanceChecks.

## Finish
Run `npm run lint` and `npm test --workspace harness`; both must pass. Then reply with: the files you changed, a short summary of each change, and the lint and test results.

</file>