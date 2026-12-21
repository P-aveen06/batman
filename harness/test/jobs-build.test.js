import assert from "node:assert/strict";
import test from "node:test";
import { STEPS } from "../jobs/build.js";
import { fakeToken, git, markTestsFail, setupJobs } from "./fixtures/jobs-support.js";

const branch = "agent/task-42";

function buildCommits(h) {
    return git(h.workspace, "log", "origin/main..HEAD", "--format=%s").split("\n");
}

test("build prepares, plans, runs Tirion and checks, then posts redacted Builder remarks", async (t) => {
    const h = await setupJobs(t);
    const realBuilder = h.agents.runBuilder;
    h.agents.runBuilder = (input) => {
        assert.equal(input.plan.summary, "Add feature");
        assert.equal(input.checks.pass, true);
        assert.ok(input.tirionSummary);
        assert.notEqual(input.startCommit, input.headCommit);
        return realBuilder(input);
    };
    await h.dispatch("build");
    assert.deepEqual(h.results, [{ job: "build", outcome: "done", branch,
        remarks: "Builder review: [redacted]", pr_url: undefined, pr_number: undefined, idempotency_key: "card-42:build-1:result-1:done" }]);
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    assert.deepEqual([...h.acceptances.keys()], ["card-42:build-1:02-plan:acceptance_checks"]);
    assert.equal(h.state.readManifest(42, "build-1").startCommit, git(h.workspace, "rev-parse", "origin/main"));
    assert.deepEqual(h.get("build", "tokens"), { planner: 12, builder: 12, tirion: 38 });
    assert.equal(h.get("build", "remarks").remarks, "Builder review: [redacted]");
    const entries = h.entries();
    const complete = entries.filter(({ event }) => event === "step_succeeded");
    assert.deepEqual(complete.map(({ step }) => step), STEPS);
    assert.deepEqual(complete[1].tokens, { in: 9, out: 3, cached: 1, reasoning: 2 });
    assert.deepEqual(complete[2].tokens, { in: 30, out: 8, cached: 0, reasoning: 0 });
    assert.equal(entries.find(({ event }) => event === "model_call").model, "test-model");
    assert.equal(entries.find(({ event }) => event === "tool_call").details.tool, "search_code");
    assert.equal(entries.find(({ event }) => event === "tool_call").details.pattern, "[redacted]");
    assert.deepEqual(entries.filter(({ event }) => event === "limit_hit").map(({ level, details }) => [level, details.limit]), [["warn", "tool_calls"]]);
    assert.equal(entries.filter(({ event }) => event === "tirion_run").length, 1);
    assert.ok(!JSON.stringify(await h.state.journalFor(42).list()).includes(fakeToken));
});

test("Planner needs-human and hard errors resolve as failed without launching Tirion", async (t) => {
    const h = await setupJobs(t);
    h.agents.runPlanner = async () => ({ plan: { needsHuman: { value: true, reason: "Clarify requirements" } } });
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "failed");
    assert.equal(h.results[0].remarks, "Clarify requirements");
    h.card.attempt = 2;
    h.agents.runPlanner = async () => { throw new Error(`model down: ${fakeToken}`); };
    await h.dispatch("build");
    assert.equal(h.results[1].outcome, "failed");
    assert.equal(h.results[1].remarks, "model down: [redacted]");
    assert.equal(h.acceptances.size, 0);
    assert.ok(!h.entries().some(({ event }) => event === "tirion_run"));
});

test("failed checks get one fix pass with their evidence and a second check", async (t) => {
    const h = await setupJobs(t);
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = (input) => {
        markTestsFail(h);
        return planner(input);
    };
    const builder = h.agents.runBuilder;
    h.agents.runBuilder = (input) => {
        assert.equal(input.checks.pass, true);
        assert.equal(input.tirionSummary.split("\n\n").length, 2);
        return builder(input);
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 2);
    const records = await h.state.journalFor(42).list({ status: "succeeded" });
    assert.match(records.find(({ stepId }) => stepId.includes(STEPS[3])).result.failures, /Fixture tests failed/u);
    assert.equal(records.find(({ stepId }) => stepId.includes(STEPS[4])).result.pass, true);
});

test("recovers a Tirion trailer commit left before the success journal write", async (t) => {
    const h = await setupJobs(t);
    let cut = true;
    h.wrapJournal = (journal) => ({
        list: journal.list.bind(journal), get: journal.get.bind(journal),
        async save(record) {
            if (cut && record.status === "succeeded" && record.stepId.includes(STEPS[2])) {
                cut = false;
                throw new Error("Simulated crash before journal write");
            }
            return journal.save(record);
        },
    });
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "failed");
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    await h.dispatch("build");
    assert.equal(h.results[1].outcome, "done");
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 1);
});

test("build version restart resets to the manifest start and writes only the new thread artifacts", async (t) => {
    const h = await setupJobs(t);
    await h.dispatch("build");
    const manifest = h.state.readManifest(42, "build-1");
    h.state.writeManifest(42, "build-1", { ...manifest, jobVersion: 0 });
    const oldPlan = h.get("build", "plan");
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = async (input) => ({ ...await planner(input), brief: "New thread brief" });
    await h.dispatch("build");
    assert.equal(h.results[1].idempotency_key, "card-42:build-1.r1:result-1:done");
    assert.equal(h.artifacts.latestThread(42, "build", 1), "build-1.r1");
    assert.deepEqual(h.artifacts.read(42, "build-1", "plan"), oldPlan);
    assert.equal(h.get("build", "plan").brief, "New thread brief");
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
});
