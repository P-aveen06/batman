Brief: Gatekeeper fixture recorder (evals/gatekeeper/make-prs.js)

Hard rules: no git writes in batman (add, commit, push, tag, stash, checkout, reset); leave every change uncommitted. Edit only evals/gatekeeper/ (new make-prs.js, record.js, run.js if needed, .gitignore, fixtures/README.md), harness/lib/sonar-client.js (only the fixture filename helper and replay reader) and new or existing tests in harness/test/ for these. Never touch .env, board/, agent/, .github/, harness/lib/agent-run.js, harness/agents/planner.js, harness/lib/checks/, harness/test/planner.test.js or harness/test/checks.test.js (another session is editing them). No new dependencies. Plain JavaScript, Node ESM, 4-space indent, double quotes, clean for eslint-plugin-sonarjs. Do not copy code blocks; reuse helpers. Do NOT run make-prs.js for real, do not push anything, do not open PRs, do not call GitHub or Sonar: build and test it only. Never print environment secrets.

1. evals/gatekeeper/make-prs.js, CLI: node --env-file-if-exists=.env evals/gatekeeper/make-prs.js [--cases G1,G2] [--dry-run]
   For each case G1-G9 (default all):
   - Work in a clone of the sample repo at evals/gatekeeper/.cache/nightshift-todo-app (clone or fetch; .cache is gitignored). The base commit is adc997680bac0bed7f406170c4e56fd3bbbcad48 (as fixtures/README.md says).
   - Refuse to run unless the clone's origin is exactly github.com/P-aveen06/nightshift-todo-app (https or ssh forms); never push to any other remote, and pass the remote explicitly on every push.
   - Create branch eval/gk-<case lowercase>-<yyyymmddHHMM UTC> from the base, apply fixtures/<case>/patch.diff (git apply --index), commit with a fixed eval identity, push that one branch.
   - Open a DRAFT PR against the repo's default branch via gh api (title "[eval] Gatekeeper <case>", body saying it is temporary and will be closed).
   - Poll sonarqube.us (project P-aveen06_nightshift-todo-app, pullRequest=N) every 20 s until a quality gate is reported for the PR's head sha (check api/project_pull_requests/list commit.sha or api/ce/component), timeout 15 min per PR.
   - Run the existing recordCase({ caseDir, pr, client }) from record.js (import it; do not shell out) with createSonarClient using SONAR_TOKEN from the environment.
   - Always, in a finally block, also on failure or timeout: close the PR via gh api (state closed) and delete the remote branch; continue with the next case; print a per-case summary line (case, PR number, sha, recorded file count or error) and exit non-zero if any case failed.
   - --dry-run prints the plan (branch names, patch files, remote) and touches nothing remote; it may read local files only.
   - All git and gh calls via execFile with argument arrays (no shell). Never log the token.
   - Inject the runners (git, gh, sonar, sleep, clock) so the logic is unit-testable.
2. Fixture filenames: make every keyed fixture filename safe on all platforms by replacing ":" with "_" as well as "/" with "_" for lines-/dups- (rule- already does this). Update sonarFilename so writer and replay reader agree, and keep the replay reader able to read the old names (lines-/dups- with ":") so existing fixtures still work. Update fixtures/README.md (filename rules, and a short "Recording real fixtures" section describing make-prs.js and the cleanup).
3. Tests (node:test, no network, no real git push): origin check refuses other remotes; branch naming; dry-run makes no remote calls; cleanup (close PR, delete branch) runs on success, record failure and Sonar timeout; poll stops on matching sha; sonarFilename new and legacy names. Coverage of new code 80% or more.
4. Finish with npm run lint and npm test --workspace harness.
