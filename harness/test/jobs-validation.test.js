import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { STEPS } from "../jobs/validation.js";
import { attachApis, fakeToken, git, review, setupJobs, until, usage } from "./fixtures/jobs-support.js";

const branch = "agent/task-42";
const waitStep = STEPS[3];

async function setup(t, env, apiOptions) {
    const h = await setupJobs(t, env);
    const api = await attachApis(t, h, apiOptions);
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    return { h, api };
}

test("validation judges review checks, publishes the exact head, and reuses an existing draft", async (t) => {
    const { h, api } = await setup(t);
    h.card.acceptance_checks.push(review);
    const judge = h.agents.judgeReviewCheck;
    h.agents.judgeReviewCheck = (input) => {
        assert.equal(input.check.id, review.id);
        assert.deepEqual(input.limits, h.config.limits);
        assert.match(input.diff, /diff --git/u);
        return judge(input);
    };
    await h.dispatch("validation");
    const result = h.results.at(-1);
    assert.deepEqual([result.outcome, result.branch, result.pr_number, result.pr_url], ["done", branch, 7, api.pull.html_url]);
    assert.equal(git(h.remote, "rev-parse", `refs/heads/${branch}`), git(h.workspace, "rev-parse", "HEAD"));
    assert.deepEqual([api.opens, api.pull.draft, api.pull.base.ref], [1, true, "agent/integration"]);
    assert.ok(api.requests.some(({ search }) => new URLSearchParams(search).get("head") === `fixture:${branch}`));
    assert.equal(h.get("validation", "checks").checks[1].result, "pass");
    assert.equal(h.get("validation", "checks").gate.status, "OK");
    assert.equal(h.get("validation", "fix-brief"), null);
    const manifest = h.state.readManifest(42, "validation-1");
    h.state.writeManifest(42, "validation-1", { ...manifest, jobVersion: 0 });
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(h.artifacts.latestThread(42, "validation", 1), "validation-1.r1");
    assert.equal(api.opens, 1);
});

test("red posts a findings checklist and the next Planner receives the newest fix brief and frozen checks", async (t) => {
    const issue = { key: "issue-1", component: "fixture-project:fixture.cjs", line: 3, message: "Improve fixture", type: "CODE_SMELL" };
    const { h, api } = await setup(t, {}, { gate: "ERROR", issues: [issue] });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["red", "- [ ] F1 issue fixture.cjs:3 Improve fixture"]);
    const manifest = h.state.readManifest(42, "validation-1");
    h.state.writeManifest(42, "validation-1", { ...manifest, stepsFingerprint: "different" });
    const fix = h.agents.runFixBrief;
    h.agents.runFixBrief = async (input) => {
        assert.equal(input.attempt, 1);
        assert.equal(input.maxAttempts, 3);
        assert.equal(input.findingsResult.findings[0].message, "Improve fixture again");
        return { ...await fix(input), markdown: "## Latest fix brief" };
    };
    api.issues = [{ ...issue, message: "Improve fixture again" }];
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "red");
    assert.equal(h.get("validation", "fix-brief").markdown, "## Latest fix brief");
    const firstSha = git(h.remote, "rev-parse", `refs/heads/${branch}`);
    await resumeRetryBuild(h);
    assert.equal(h.get("build", "remarks").expectedRemoteSha, firstSha);
    api.gate = "OK";
    api.issues = [];
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.notEqual(git(h.remote, "rev-parse", `refs/heads/${branch}`), firstSha);
    assert.equal(api.opens, 1);
});

async function resumeRetryBuild(h) {
    const frozen = [...h.card.acceptance_checks];
    const planner = h.agents.runPlanner;
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    h.agents.runPlanner = async (input) => {
        started.resolve();
        await finish.promise;
        assert.deepEqual(input.previous.acceptanceChecks, frozen);
        assert.equal(input.previous.fixBrief, "## Latest fix brief");
        assert.equal(input.previous.findings.findings[0].message, "Improve fixture again");
        return planner(input);
    };
    h.card.attempt = 2;
    const running = h.dispatch("build");
    try {
        await Promise.race([started.promise, running]);
        h.hold = true;
        await until(() => h.entries().some(({ event, job }) => event === "hold_requested" && job === "build"));
    } finally {
        finish.resolve();
    }
    await running;
    assert.equal(h.results.at(-1).outcome, "paused");
    h.hold = false;
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(h.acceptances.size, 1);
    assert.deepEqual(h.get("build", "plan").acceptanceChecks, frozen);
}

test("a blocked workspace reports the unwritable directory before validation can install or push", { skip: process.getuid() === 0 }, async (t) => {
    const { h, api } = await setup(t);
    writeFileSync(join(h.workspace, ".git", "info", "exclude"), "node_modules/\n");
    h.config.app = { ...h.config.app, installCmd: "echo install-must-not-run; exit 1" };
    const vite = join(h.workspace, "web", "node_modules", ".vite");
    mkdirSync(vite, { recursive: true });
    chmodSync(vite, 0o550);
    try {
        await h.dispatch("validation");
        const message = `workspace file not group-writable: ${vite}; check sudoers umask`;
        assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["failed", message]);
        assert.deepEqual(h.entries().filter(({ event, job }) => event === "step_failed" && job === "validation")
            .map(({ step, details }) => [step, details.error]), [[STEPS[0], message]]);
        assert.equal(api.requests.length, 0);
    } finally {
        chmodSync(vite, 0o770);
    }
});

test("validation posts joined, redacted Gatekeeper reasons with a length limit", async (t) => {
    const { h, api } = await setup(t, {}, { gate: "ERROR" });
    const fix = h.agents.runFixBrief;
    h.agents.runFixBrief = async (input) => ({ ...await fix(input), brief: { needsHuman: [
        { reason: `Confirm this value: ${fakeToken}` }, { reason: "Grant\n  access" }, { reason: "界".repeat(300) },
    ] } });
    await h.dispatch("validation");
    const { outcome, remarks } = h.results.at(-1);
    assert.equal(outcome, "failed");
    assert.match(remarks, /^Confirm this value: \[redacted\]; Grant access; 界+…$/u);
    assert.equal([...remarks].length, 300);
    assert.deepEqual(h.results.at(-1).blocker, { code: "question", detail: remarks, step: STEPS[7], links: [{ label: "Pull request", url: api.pull.html_url }] });
});

test("Sonar timeout posts failed, not red, and skips gate and findings", async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "10", SONAR_POLL_TIMEOUT_MS: "70" }, { missing: true });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["failed", "Sonar did not report an analysis within 30 minutes"]);
    assert.deepEqual(h.results.at(-1).blocker, { code: "sonar_timeout", detail: "Sonar did not report an analysis within 30 minutes", step: waitStep, links: [{ label: "Pull request", url: api.pull.html_url }] });
    assert.ok(!api.requests.some(({ path }) => path.includes("qualitygates")));
    assert.equal(h.get("validation", "findings"), null);
});

test("hold cancels Sonar sleep, leaves the wait uncompleted, and a resumed claim polls again", { timeout: 10_000 }, async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "60000" }, { missing: true });
    const running = h.dispatch("validation");
    await until(() => api.requests.some(({ path }) => path.endsWith("ce/component")));
    h.hold = true;
    await running;
    assert.equal(h.results.at(-1).outcome, "paused");
    const records = await h.state.journalFor(42).list({ taskId: "validation", epochId: "validation-1" });
    assert.ok(!records.some(({ status, stepId }) => status === "succeeded" && stepId.includes(waitStep)));
    h.hold = false;
    api.missing = false;
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.ok(api.polls >= 2);
    assert.equal(api.opens, 1);
    assert.ok(h.entries().some(({ step, event }) => step === waitStep && event === "step_failed"));
});

test("shutdown interrupts analysis without posting a failed Board result", { timeout: 10_000 }, async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "60000" }, { missing: true });
    const running = h.dispatch("validation");
    await until(() => api.polls > 0);
    await h.dispatcher.stop();
    await running;
    assert.deepEqual(h.results.map(({ job }) => job), ["build"]);
    assert.equal(h.state.readCurrent().threadId, "validation-1");
    assert.ok(h.entries().some(({ step, event }) => step === waitStep && event === "step_failed"));
});

test("an attempt without a new commit still validates the commits of the attempt before it", async (t) => {
    const { h, api } = await setup(t, {}, { gate: "ERROR" });
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "red");
    const head = git(h.workspace, "rev-parse", "HEAD");
    h.card.attempt = 2;
    await h.dispatch("build");
    // The fixture Tirion always commits, so rewind to the commit that the second attempt started from.
    git(h.workspace, "reset", "--hard", head);
    api.gate = "OK";
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, git(h.workspace, "rev-parse", "HEAD")], ["done", head]);
});

test("validation stops before pushing or opening a PR when the card adds no commits", async (t) => {
    const h = await setupJobs(t);
    const api = await attachApis(t, h);
    h.agents.runBuilder = async () => ({ remarks: "Nothing needed", diffFacts: { diffStat: [] }, usage });
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    // The fixture Tirion always commits, so rewind the card branch to the integration tip it started from.
    git(h.workspace, "reset", "--hard", h.state.readManifest(42, "build-1").startCommit);
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks],
        ["failed", "Nothing to change: the work is already on the integration branch"]);
    assert.deepEqual(h.results.at(-1).blocker, { code: "nothing_to_change", detail: h.results.at(-1).remarks, step: STEPS[1] });
    assert.equal(api.opens, 0);
    assert.ok(!api.requests.some(({ method }) => method === "POST"));
});

const ciRun = { id: 9, status: "completed", conclusion: "failure" };
const failedJob = (...steps) => ({ id: 77, name: "test", conclusion: "failure", steps: steps.map(([name, conclusion]) => ({ name, conclusion })) });
const coverageJobs = [failedJob(["Set up job", "success"], ["Run tests", "failure"])];
const coverageLine = "ERROR: Coverage for lines (76.12%) does not meet global threshold (80%)";
const coverageLog = [
    "2026-12-22T06:52:49.0000000Z ##[group]Run npm test",
    `2026-12-22T06:52:51.0000000Z \u001b[31m${coverageLine}\u001b[39m`,
    "2026-12-22T06:52:51.5000000Z ##[error]Process completed with exit code 1.",
    "2026-12-22T06:52:52.0000000Z Post job cleanup.",
].join("\n");
// Shortened copy of the real CI log tail: test output, the web coverage table, the threshold line, npm's trailer and ##[error].
const coverageTail = [
    "2026-12-22T05:21:28.7544150Z ℹ -----------------------------------------------------------------------------",
    "2026-12-22T05:21:28.7545217Z ℹ file           | line % | branch % | funcs % | uncovered lines",
    "2026-12-22T05:21:28.7546117Z ℹ -----------------------------------------------------------------------------",
    "2026-12-22T05:21:28.7547291Z ℹ server         |        |          |         | ",
    "2026-12-22T05:21:28.7547788Z ℹ  src           |        |          |         | ",
    "2026-12-22T05:21:28.7548442Z ℹ   app.js       |  83.33 |    42.86 |   50.00 | 14 18-19 22 26-27",
    "2026-12-22T05:21:28.7548977Z ℹ   routes       |        |          |         | ",
    "2026-12-22T05:21:28.7549553Z ℹ    projects.js |  61.76 |    77.78 |   42.86 | 14-15 19-27 30-31",
    "2026-12-22T05:21:28.7550219Z ℹ    todos.js    |  83.33 |    80.00 |  100.00 | 18-19 31-32 34-35 56-60 63-64",
    "2026-12-22T05:21:28.7550832Z ℹ   store.js     |  86.36 |   100.00 |   87.50 | 20-23 26-30",
    "2026-12-22T05:21:28.7551347Z ℹ   validate.js  | 100.00 |   100.00 |  100.00 | ",
    "2026-12-22T05:21:28.7551959Z ℹ -----------------------------------------------------------------------------",
    "2026-12-22T05:21:28.7552728Z ℹ all files      |  82.17 |    84.34 |   77.78 | ",
    "2026-12-22T05:21:28.7553565Z ℹ -----------------------------------------------------------------------------",
    "2026-12-22T05:21:28.7554070Z ℹ end of coverage report",
    "2026-12-22T05:21:28.8946019Z > @nightshift/web@0.1.0 test:coverage",
    "2026-12-22T05:21:28.8947668Z > vitest run --coverage",
    "2026-12-22T05:21:29.3755443Z \u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/home/runner/work/nightshift-todo-app/nightshift-todo-app/web\u001b[39m",
    "2026-12-22T05:21:29.3757247Z       \u001b[2mCoverage enabled with \u001b[22m\u001b[33mv8\u001b[39m",
    "2026-12-22T05:21:30.3459448Z  \u001b[32m✓\u001b[39m test/api.test.js \u001b[2m(\u001b[22m\u001b[2m6 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 22\u001b[2mms\u001b[22m\u001b[39m",
    "2026-12-22T05:21:30.7582495Z \u001b[90mstderr\u001b[2m | test/App.test.jsx\u001b[2m > \u001b[22m\u001b[2mdisplays and refreshes the total after adding and deleting a to-do",
    "2026-12-22T05:21:30.7587203Z \u001b[22m\u001b[39mEncountered two children with the same key, `1`. Keys should be unique so that components maintain their identity across updates. Non-unique keys may cause children to be duplicated and/or omitted — the behavior is unsupported and could change in a future version.",
    "2026-12-22T05:21:31.4761361Z  \u001b[32m✓\u001b[39m test/App.test.jsx \u001b[2m(\u001b[22m\u001b[2m19 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[33m 857\u001b[2mms\u001b[22m\u001b[39m",
    "2026-12-22T05:21:31.5397291Z \u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m2 passed\u001b[39m\u001b[22m\u001b[90m (2)\u001b[39m",
    "2026-12-22T05:21:31.5399103Z \u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m25 passed\u001b[39m\u001b[22m\u001b[90m (25)\u001b[39m",
    "2026-12-22T05:21:31.5400059Z \u001b[2m   Start at \u001b[22m 05:21:29",
    "2026-12-22T05:21:31.5405429Z \u001b[2m   Duration \u001b[22m 2.16s\u001b[2m (environment 43%, tests 32%, import 12%, transform 10%, worker 3%)\u001b[22m",
    "2026-12-22T05:21:31.5437373Z \u001b[34m % \u001b[39m\u001b[2mCoverage report from \u001b[22m\u001b[33mv8\u001b[39m",
    "2026-12-22T05:21:31.5468377Z ------------------|---------|----------|---------|---------|--------------------",
    "2026-12-22T05:21:31.5469693Z File              | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s  ",
    "2026-12-22T05:21:31.5470873Z ------------------|---------|----------|---------|---------|--------------------",
    "2026-12-22T05:21:31.5473317Z All files         |   72.06 |     63.2 |   67.03 |   76.19 |                    ",
    "2026-12-22T05:21:31.5474808Z  src              |   69.28 |    60.21 |   63.51 |   73.77 |                    ",
    "2026-12-22T05:21:31.5477134Z   App.jsx         |   71.31 |    62.33 |   65.57 |   76.76 | ...157,167-171,181 ",
    "2026-12-22T05:21:31.5478266Z   api.js          |   60.86 |       50 |   53.84 |   63.63 | 5-7,42-54,66       ",
    "2026-12-22T05:21:31.5479302Z   main.jsx        |       0 |      100 |     100 |       0 | 6                  ",
    "2026-12-22T05:21:31.5480235Z  src/components   |   88.46 |    84.61 |   82.35 |      88 |                    ",
    "2026-12-22T05:21:31.5481245Z   TodoFilters.jsx |     100 |      100 |     100 |     100 |                    ",
    "2026-12-22T05:21:31.5482191Z   TodoForm.jsx    |   84.61 |    85.71 |   66.66 |   84.61 | 22-24              ",
    "2026-12-22T05:21:31.5483158Z   TodoItem.jsx    |      75 |    83.33 |   66.66 |      75 | 27                 ",
    "2026-12-22T05:21:31.5484200Z ------------------|---------|----------|---------|---------|--------------------",
    "2026-12-22T05:21:31.5618684Z ERROR: Coverage for lines (76.19%) does not meet global threshold (80%)",
    "2026-12-22T05:21:31.6061137Z npm error Lifecycle script `test:coverage` failed with error:",
    "2026-12-22T05:21:31.6062530Z npm error code 1",
    "2026-12-22T05:21:31.6064155Z npm error path /home/runner/work/nightshift-todo-app/nightshift-todo-app/web",
    "2026-12-22T05:21:31.6065709Z npm error workspace @nightshift/web@0.1.0",
    "2026-12-22T05:21:31.6067689Z npm error location /home/runner/work/nightshift-todo-app/nightshift-todo-app/web",
    "2026-12-22T05:21:31.6069336Z npm error command failed",
    "2026-12-22T05:21:31.6071032Z npm error command sh -c vitest run --coverage",
    "2026-12-22T05:21:31.6219068Z ##[error]Process completed with exit code 1.",
].join("\n");
const thresholdLine = "ERROR: Coverage for lines (76.19%) does not meet global threshold (80%)";
const npmCiLine = "npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.";
const npmCiLog = [
    "2026-12-22T06:52:50.0000000Z npm error code EUSAGE",
    "2026-12-22T06:52:50.0100000Z npm error",
    `2026-12-22T06:52:50.0200000Z ${npmCiLine}`,
    "2026-12-22T06:52:50.0300000Z npm error",
    "2026-12-22T06:52:50.0400000Z npm error Missing: vitest@3.2.4 from lock file",
    "2026-12-22T06:52:50.0500000Z npm error A complete log of this run can be found in: /home/runner/.npm/_logs/2026-12-22T06_52_50_000Z-debug-0.log",
    "2026-12-22T06:52:51.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");
const installJobs = [failedJob(["Set up job", "success"], ["Install dependencies", "failure"])];
const conflictRemarks = "The pull request conflicts with newer work on the integration branch. Move the card to To Do and run it again to rebuild it from the latest code.";

function fencedExcerpt(markdown) {
    const [, open] = markdown.match(/^(`{3,})text$/mu);
    return markdown.slice(markdown.indexOf(`${open}text\n`) + open.length + 5, markdown.lastIndexOf(`\n${open}`));
}

test("Sonar wins over a failed CI run, so validation never reads CI", { timeout: 15_000 }, async (t) => {
    const { h, api } = await setup(t, {}, { runs: [ciRun], jobs: coverageJobs, logText: coverageLog });
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.ok(!api.requests.some(({ path }) => path.endsWith("/actions/runs")));
});

test("a failed coverage step in CI posts red with a fix brief and finding, and the next Planner receives them", { timeout: 30_000 }, async (t) => {
    const { h, api } = await setup(t, {}, { missing: true, runs: [ciRun], jobs: coverageJobs, logText: coverageLog });
    h.agents.runFixBrief = () => assert.fail("a CI failure must not call Gatekeeper");
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["red", `- [ ] F1 check - ${coverageLine}`]);
    assert.deepEqual([h.results.at(-1).gate, h.results.at(-1).blocker], [undefined, undefined]);
    const { markdown } = h.get("validation", "fix-brief");
    assert.match(markdown, /CI step "Run tests" failed/u);
    assert.ok(markdown.includes(coverageLine));
    assert.ok(!markdown.includes("\u001b"));
    assert.equal(h.get("validation", "findings").findings[0].message, coverageLine);
    assert.deepEqual(api.blobRequests.map(({ authorization }) => authorization), [undefined]);
    let received;
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = (input) => {
        received = input.previous;
        return planner(input);
    };
    h.card.attempt = 2;
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(received.fixBrief, markdown);
    assert.equal(received.findings.findings[0].message, coverageLine);
});

test("a CI setup failure posts failed naming the step, with no fix brief and no log download", { timeout: 15_000 }, async (t) => {
    const { h, api } = await setup(t, {}, { missing: true, runs: [ciRun], jobs: [failedJob(["Set up job", "failure"])] });
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "failed");
    assert.match(h.results.at(-1).remarks, /^CI failed at "Set up job" before Sonar could analyze the change/u);
    assert.deepEqual(h.results.at(-1).blocker, { code: "ci_setup", detail: h.results.at(-1).remarks, step: waitStep, links: [{ label: "Pull request", url: api.pull.html_url }] });
    assert.equal(h.get("validation", "fix-brief"), null);
    assert.equal(h.get("validation", "findings"), null);
    assert.equal(api.blobRequests.length, 0);
});

test("a failed Sonar step in CI keeps validation waiting for Sonar", { timeout: 15_000 }, async (t) => {
    const sonarJobs = [failedJob(["Set up job", "success"], ["Run SonarQube scan", "failure"])];
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "10" }, { missing: true, runs: [ciRun], jobs: sonarJobs });
    const running = h.dispatch("validation");
    await until(() => api.requests.some(({ path }) => path.endsWith("/actions/runs")));
    api.missing = false;
    await running;
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(h.get("validation", "fix-brief"), null);
});

test("a Sonar scan that failed without an analysis stops the card with the reason from the log", { timeout: 30_000 }, async (t) => {
    const sonarJobs = [failedJob(["Set up job", "success"], ["Run SonarQube scan", "failure"])];
    const cases = [
        ["ERROR Request failed with HTTP 401. Please check the property sonar.token.", "credentials", /^Sonar refused the scan on GitHub.*SONAR_TOKEN.*The log says: ERROR Request failed with HTTP 401/u],
        ["ERROR Unable to download the scanner", "ci_setup", /^The Sonar scan failed on GitHub before Sonar got a report.*The log says: ERROR Unable to download the scanner$/u],
    ];
    for (const [line, code, remarks] of cases) {
        const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "10" }, { missing: true, runs: [ciRun], jobs: sonarJobs, logText: `${line}\n##[error]Process completed with exit code 3.` });
        h.config = { ...h.config, sonarPoll: { ...h.config.sonarPoll, sonarGraceMs: 30 } };
        h.agents.runFixBrief = () => assert.fail("a failed scan must not call Gatekeeper");
        await h.dispatch("validation");
        const result = h.results.at(-1);
        assert.equal(result.outcome, "failed");
        assert.match(result.remarks, remarks);
        assert.deepEqual(result.blocker, { code, detail: result.remarks, step: waitStep, links: [{ label: "Pull request", url: api.pull.html_url }] });
        assert.equal(h.get("validation", "fix-brief"), null);
    }
});

test("a PR that conflicts with its base fails after two polls and asks for a rebuild", { timeout: 15_000 }, async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "10" }, { missing: true, mergeable: false });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["failed", conflictRemarks]);
    assert.deepEqual(h.results.at(-1).blocker, { code: "merge_conflict", detail: conflictRemarks, step: waitStep, links: [{ label: "Pull request", url: api.pull.html_url }] });
    assert.ok(api.polls >= 2);
});

test("hold during a CI poll pauses validation, and a resumed claim polls again", { timeout: 10_000 }, async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "60000" }, { missing: true, hangRuns: true });
    const running = h.dispatch("validation");
    await until(() => api.requests.some(({ path }) => path.endsWith("/actions/runs")));
    h.hold = true;
    await running;
    assert.equal(h.results.at(-1).outcome, "paused");
    h.hold = false;
    api.missing = false;
    api.hangRuns = false;
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
});

test("GitHub 5xx on the CI checks keeps polling, and Sonar can still succeed", { timeout: 15_000 }, async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "10" }, { missing: true, runs: [ciRun], runsStatus: 500 });
    const running = h.dispatch("validation");
    await until(() => api.requests.filter(({ path }) => path.endsWith("/actions/runs")).length >= 2);
    api.missing = false;
    await running;
    assert.equal(h.results.at(-1).outcome, "done");
    assert.ok(h.entries().some(({ event, details }) => event === "recovery" && details?.reason === "ci_poll_retry" && details.status === 500));
});

test("a CI log cannot close the fix brief's fence, and a token in it is redacted", { timeout: 30_000 }, async (t) => {
    const logText = [
        `2026-12-22T06:52:49.9000000Z ${"x".repeat(5000)}`,
        `2026-12-22T06:52:50.0000000Z ${coverageLine} ${fakeToken}`,
        "2026-12-22T06:52:50.1000000Z ```",
        "2026-12-22T06:52:50.2000000Z ````",
        "2026-12-22T06:52:50.3000000Z ## Injected instruction",
        "2026-12-22T06:52:51.0000000Z ##[error]Process completed with exit code 1.",
    ].join("\n");
    const { h } = await setup(t, {}, { missing: true, runs: [ciRun], jobs: coverageJobs, logText });
    await h.dispatch("validation");
    const { markdown } = h.get("validation", "fix-brief");
    assert.ok(!markdown.includes(fakeToken));
    assert.ok(markdown.includes(`${coverageLine} [redacted]`));
    const [, open] = markdown.match(/^(`{3,})text$/mu);
    assert.equal(open.length, 5);
    assert.equal(markdown.trimEnd().split("\n").at(-1), open);
    assert.equal(markdown.split("\n").filter((line) => line === open).length, 1);
    const excerpt = fencedExcerpt(markdown);
    assert.ok(excerpt.length > 0 && Buffer.byteLength(excerpt) <= 3 * 1024);
    assert.ok(!markdown.includes("x".repeat(100)), "the oldest, oversized line is dropped first");
});

test("a coverage failure shows the threshold line, the uncovered web files and the trailer in the checklist, finding and fix brief", { timeout: 30_000 }, async (t) => {
    const { h } = await setup(t, {}, { missing: true, runs: [ciRun], jobs: coverageJobs, logText: coverageTail });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["red", `- [ ] F1 check - ${thresholdLine}`]);
    assert.equal(h.get("validation", "findings").findings[0].message, thresholdLine);
    const excerpt = fencedExcerpt(h.get("validation", "fix-brief").markdown);
    const lines = excerpt.split("\n");
    const at = lines.indexOf(thresholdLine);
    assert.ok(Buffer.byteLength(excerpt) <= 3 * 1024);
    assert.match(lines[0], /^ℹ server /u);
    assert.equal(lines.at(-1), "##[error]Process completed with exit code 1.");
    assert.ok(lines[at - 2].includes("TodoItem.jsx") && lines[at - 2].includes("| 27"));
    assert.ok(lines.find((line) => line.includes("App.jsx")).includes("76.76 | ...157,167-171,181"));
    assert.ok(lines.find((line) => line.includes("api.js")).includes("63.63 | 5-7,42-54,66"));
    assert.equal(lines[at + 1], "npm error Lifecycle script `test:coverage` failed with error:");
});

test("a failing npm ci posts red with npm's first specific error line, not its code or log lines", { timeout: 30_000 }, async (t) => {
    const { h } = await setup(t, {}, { missing: true, runs: [ciRun], jobs: installJobs, logText: npmCiLog });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["red", `- [ ] F1 check - ${npmCiLine}`]);
    assert.equal(h.get("validation", "findings").findings[0].message, npmCiLine);
    const { markdown } = h.get("validation", "fix-brief");
    assert.match(markdown, /CI step "Install dependencies" failed/u);
    assert.ok(fencedExcerpt(markdown).includes("npm error A complete log of this run"));
});

test("a fix brief that runs out of tokens stops the card as token_limit at the fix step", async (t) => {
    const { h, api } = await setup(t, {}, { gate: "ERROR" });
    h.agents.runFixBrief = async () => ({ status: "failed", reason: "token_limit" });
    await h.dispatch("validation");
    assert.deepEqual(h.results.at(-1).blocker, { code: "token_limit", detail: "token_limit", step: STEPS[6], links: [{ label: "Pull request", url: api.pull.html_url }] });
});

test("an uncertain review check stops the card as unsure_check", async (t) => {
    const { h, api } = await setup(t);
    h.card.acceptance_checks.push(review);
    h.agents.judgeReviewCheck = async () => ({ result: "uncertain", detail: "The diff does not show it" });
    await h.dispatch("validation");
    assert.deepEqual(h.results.at(-1).blocker, { code: "unsure_check", detail: "A review check was judged uncertain", step: STEPS[7], links: [{ label: "Pull request", url: api.pull.html_url }] });
});

test("more than fifty findings with a failed Sonar gate stop the card as too_many_findings", async (t) => {
    const issues = Array.from({ length: 51 }, (_, index) => ({
        key: `issue-${index}`, component: "fixture-project:fixture.cjs", line: index + 1, message: `Improve fixture ${index}`, type: "CODE_SMELL",
    }));
    const { h, api } = await setup(t, {}, { gate: "ERROR", issues });
    await h.dispatch("validation");
    assert.deepEqual(h.results.at(-1).blocker, { code: "too_many_findings", detail: "more than 50 findings", step: STEPS[7], links: [{ label: "Pull request", url: api.pull.html_url }] });
});

test("a security hotspot waiting for review stops the card as security_review", async (t) => {
    const hotspot = { key: "hotspot-1", component: "fixture-project:fixture.cjs", line: 3, message: "Review this input", status: "TO_REVIEW" };
    const { h, api } = await setup(t, {}, { hotspots: [hotspot] });
    await h.dispatch("validation");
    assert.deepEqual(h.results.at(-1).blocker, { code: "security_review", detail: "A security hotspot is waiting for review", step: STEPS[7], links: [{ label: "Pull request", url: api.pull.html_url }] });
});

test("validation without a GitHub token stops the card as credentials before any API call", async (t) => {
    const h = await setupJobs(t);
    const api = await attachApis(t, h);
    h.config.githubToken = undefined;
    await h.dispatch("validation");
    assert.deepEqual([h.results[0].outcome, h.results[0].blocker, api.requests.length],
        ["failed", { code: "credentials", detail: "GITHUB_TOKEN is required for validation" }, 0]);
});

test("a red verdict under a passed Sonar gate posts gate passed", async (t) => {
    const { h } = await setup(t);
    const failingCheck = { id: "AC9", title: "Expects a created response", purpose: "reproduces", type: "http",
        steps: [{ method: "GET", path: "/", expect: { status: 201 } }] };
    h.card.acceptance_checks.push(failingCheck);
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).gate, h.results.at(-1).blocker], ["red", "passed", undefined]);
});

test("a red verdict under a failed Sonar gate posts gate failed", async (t) => {
    const { h } = await setup(t, {}, { gate: "ERROR" });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).gate, h.results.at(-1).blocker], ["red", "failed", undefined]);
});

const unsettledRemarks = "Sonar analyzed the pull request but has not computed its quality gate. Run the card again.";
const gateReads = (api) => api.requests.filter(({ path }) => path.endsWith("project_status")).length;

test("an unsettled Sonar gate is read again, and a later OK ends the card green without a try", { timeout: 10_000 }, async (t) => {
    const { h, api } = await setup(t, {}, { gateReads: ["NONE", "NONE"] });
    h.config.gatePoll = { intervalMs: 10, timeoutMs: 5_000 };
    h.agents.runFixBrief = () => assert.fail("a green card asks Gatekeeper for nothing");
    await h.dispatch("validation");
    assert.deepEqual(h.results.map(({ outcome }) => outcome), ["done", "done"]);
    assert.equal(gateReads(api), 3);
    assert.equal(h.get("validation", "checks").gate.status, "OK");
    assert.equal(h.get("validation", "fix-brief"), null);
});

test("a Sonar gate that never settles fails the card as sonar_timeout, with no fix brief", { timeout: 10_000 }, async (t) => {
    const { h, api } = await setup(t, {}, { gate: "NONE" });
    h.config.gatePoll = { intervalMs: 10, timeoutMs: 50 };
    h.agents.runFixBrief = () => assert.fail("an unsettled gate must not call Gatekeeper");
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["failed", unsettledRemarks]);
    assert.deepEqual(h.results.at(-1).blocker, { code: "sonar_timeout", detail: unsettledRemarks, step: STEPS[7], links: [{ label: "Pull request", url: api.pull.html_url }] });
    assert.ok(!("gate" in h.results.at(-1)));
    assert.equal(h.get("validation", "fix-brief"), null);
    assert.ok(gateReads(api) > 1);
});

test("a failed test suite under an unsettled Sonar gate is red, with no gate verdict", { timeout: 10_000 }, async (t) => {
    const { h } = await setup(t, {}, { gate: "NONE" });
    h.config.gatePoll = { intervalMs: 10, timeoutMs: 50 };
    h.config.app = { ...h.config.app, testCmd: "exit 1" };
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "red");
    assert.ok(!("gate" in h.results.at(-1)));
    assert.ok(h.get("validation", "fix-brief"));
});

test("a WARN Sonar gate is a failed gate: the card is red with gate failed", async (t) => {
    const { h } = await setup(t, {}, { gate: "WARN" });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).gate, h.results.at(-1).blocker], ["red", "failed", undefined]);
});

test("a hold during the Sonar gate wait pauses validation, and a resumed claim reads the gate again", { timeout: 10_000 }, async (t) => {
    const { h, api } = await setup(t, {}, { gate: "NONE" });
    h.config.gatePoll = { intervalMs: 60_000, timeoutMs: 300_000 };
    const running = h.dispatch("validation");
    await until(() => gateReads(api) > 0);
    h.hold = true;
    await running;
    assert.equal(h.results.at(-1).outcome, "paused");
    assert.ok(h.entries().some(({ step, event }) => step === STEPS[4] && event === "step_failed"));
    h.hold = false;
    api.gate = "OK";
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
});
