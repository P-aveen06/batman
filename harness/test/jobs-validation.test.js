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
    const { h } = await setup(t, {}, { gate: "ERROR" });
    const fix = h.agents.runFixBrief;
    h.agents.runFixBrief = async (input) => ({ ...await fix(input), brief: { needsHuman: [
        { reason: `Confirm this value: ${fakeToken}` }, { reason: "Grant\n  access" }, { reason: "界".repeat(300) },
    ] } });
    await h.dispatch("validation");
    const { outcome, remarks } = h.results.at(-1);
    assert.equal(outcome, "failed");
    assert.match(remarks, /^Confirm this value: \[redacted\]; Grant access; 界+…$/u);
    assert.equal([...remarks].length, 300);
});

test("Sonar timeout posts failed, not red, and skips gate and findings", async (t) => {
    const { h, api } = await setup(t, { SONAR_POLL_INTERVAL_MS: "10", SONAR_POLL_TIMEOUT_MS: "70" }, { missing: true });
    await h.dispatch("validation");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks], ["failed", "Sonar did not report an analysis within 30 minutes"]);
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
    assert.equal(api.opens, 0);
    assert.ok(!api.requests.some(({ method }) => method === "POST"));
});
