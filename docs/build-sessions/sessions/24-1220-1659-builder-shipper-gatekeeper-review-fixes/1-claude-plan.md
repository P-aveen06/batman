Fix brief: Builder/Shipper/Gatekeeper review fixes.

Hard rules: no git writes; edit only harness/lib/findings.js, harness/lib/decide.js, harness/lib/sanitize.js, harness/lib/pr-body.js, harness/lib/sonar-client.js, harness/agents/shipper.js, harness/agents/builder.js (only if needed for item 2), a new harness/lib/check-status.js, and their tests in harness/test/; never agent-run.js or any Planner file; no new dependencies; no copied code blocks.

1. One meaning of 'failed check': add harness/lib/check-status.js exporting isFailedCheck(check), true when the check is neither a pass (result 'pass' or passed true) nor 'uncertain'. Use it in both findings.js and decide.js, so a check with result 'error', 'skipped' or no result becomes a finding as well as failing the verdict. Test: a check with result 'error' gives a red verdict and a check finding.
2. sanitize.js pathsIn(text, knownFiles): count a token as a path only if it contains '/' or equals the basename of a file in knownFiles (the diffStat files). The Builder and Shipper validators pass their diffStat files. Tests: 'e.g.', 'Node.js' and 'Express.js' are not paths; 'server/src/store.js' and 'store.js' (when it is in the diff) are.
3. shipper.js link allowlist: allow repoUrl, boardHost, sonarcloud.io, sonarqube.us and the host of facts.gate.url. Test: a link to https://sonarqube.us/... passes.
4. sonar-client.js: give every fetch signal AbortSignal.timeout(30000), treated as a retryable network error. Test with a fake fetch that rejects with a TimeoutError.
5. sanitize.js stripHtmlComments: repeat the replace until nothing changes. Test: '<!<!-- x -->-- hidden' leaves no '<!--'.
6. sanitize.js escapeMentions: also leave '@' alone when it follows '_', '.' or '+' (email local parts). Test: 'x_@y.com' is unchanged.
7. pr-body.js: a check with result 'uncertain' shows 'uncertain', not 'fail'.
8. decide.js: a missing findingsResult counts as Sonar not reported (verdict 'failed', usesTry false).

Finish with npm run lint and npm test --workspace harness.
