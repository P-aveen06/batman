Brief: Builder v3 evidence-path fix.

Hard rules: no git writes in batman (add, commit, push, tag, stash, checkout, reset); leave every change uncommitted. Edit only harness/agents/builder.js and harness/test/builder.test.js. Do not touch any Planner file, harness/lib/agent-run.js, harness/lib/sanitize.js, evals/, .env. No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, clean for eslint-plugin-sonarjs. No real model calls in tests (scripted provider).

1. In harness/agents/builder.js, the step-evidence path validation (planSteps[].evidence) must also allow paths listed in plan.files (planned files that may not have been written, e.g. "server/test/todos.test.js was not added"). Keep rejecting any other unknown path. Leave risks[].file validation unchanged (diff stat only).
2. Add a test: evidence naming a planned-but-unchanged file is accepted without a repair; evidence naming a path that is neither changed nor planned is still rejected.
3. Set BUILDER_VERSION to "builder-v3".
Finish with npm run lint and npm test --workspace harness.
