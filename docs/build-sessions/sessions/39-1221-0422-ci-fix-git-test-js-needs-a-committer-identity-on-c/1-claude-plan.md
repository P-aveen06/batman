# CI fix: git.test.js needs a committer identity on CI

GitHub Actions run 50726184187 (SonarQube scan on main, fe4b99b) failed 1 of 195 tests: `harness/test/git.test.js:112` runs a raw `git commit --author=Fixture <fixture@localhost> ...` in a fixture repo. The CI runner has no global git identity, so git fails with "Committer identity unknown / empty ident name". Production code (`harness/lib/git.js` commitStep) already sets both author and committer, so only the test is affected.

Edit only `harness/test/git.test.js` (and, if other raw fixture commits in harness tests have the same problem, those test helpers). Make every raw `git commit` in test fixtures set its own identity, e.g. pass `-c user.name=Fixture -c user.email=fixture@localhost` before `commit`, or set `GIT_AUTHOR_NAME/EMAIL` and `GIT_COMMITTER_NAME/EMAIL` in the env of the fixture git helper. Do not rely on the machine's global git config.
Check: grep harness/test for other `"commit"` calls in fixture helpers (e.g. fixtures/jobs-support.js, report-agent.js gitFixture) and make them identity-independent the same way.
Verify with an empty global identity: `HOME=$(mktemp -d) GIT_CONFIG_NOSYSTEM=1 npm test --workspace harness` must pass (Chromium test may fail inside the sandbox; that is known), plus `npm run lint`.
No git writes in this repository. No other files.
