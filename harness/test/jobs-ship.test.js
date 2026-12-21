import assert from "node:assert/strict";
import test from "node:test";
import { STEPS } from "../jobs/ship.js";
import { attachApis, setupJobs } from "./fixtures/jobs-support.js";

test("ships the validated draft using agent facts and fallback copy, then posts the board link", async (t) => {
    const h = await setupJobs(t);
    const api = await attachApis(t, h);
    await h.dispatch("build");
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    const shipper = h.agents.runShipper;
    h.agents.runShipper = (input) => {
        assert.equal(input.plan.summary, "Add feature");
        assert.equal(input.remarks, "Builder review: [redacted]");
        assert.equal(input.commits[0].subject, "Implement Nightshift plan");
        assert.deepEqual(input.diffFacts.diffStat, []);
        assert.equal(input.facts.gate.status, "OK");
        assert.equal(input.facts.checks[0].passed, true);
        assert.equal(input.facts.tokensByAgent.builder, 12);
        return shipper(input);
    };
    await h.dispatch("ship");
    assert.equal(api.pull.draft, false);
    assert.deepEqual(api.updates, [{ title: "[Nightshift] Fixture fallback", body: "## What changed\n\nNew feature" }]);
    assert.equal(api.marks, 1);
    assert.deepEqual(h.events.get("card-42:ship-1:03-post-link:pr_ready"), {
        kind: "pr_ready", summary: `PR ready: ${api.pull.html_url}`,
        details: { pr_url: api.pull.html_url, pr_number: 7 }, actor: "harness", idempotency_key: "card-42:ship-1:03-post-link:pr_ready",
    });
    const result = h.results.at(-1);
    assert.deepEqual([result.outcome, result.pr_number, result.branch], ["done", 7, "agent/task-42"]);
    assert.deepEqual(h.entries().filter(({ event, job }) => event === "step_succeeded" && job === "ship").map(({ step }) => step), STEPS);
    const manifest = h.state.readManifest(42, "ship-1");
    h.state.writeManifest(42, "ship-1", { ...manifest, jobVersion: 0 });
    await h.dispatch("ship");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(api.marks, 1);
});

test("ship refuses a missing GitHub credential without contacting the API", async (t) => {
    const h = await setupJobs(t);
    const api = await attachApis(t, h);
    h.config.githubToken = undefined;
    await h.dispatch("ship");
    assert.deepEqual([h.results[0].outcome, h.results[0].remarks, api.requests.length], ["failed", "GITHUB_TOKEN is required for shipping", 0]);
});
