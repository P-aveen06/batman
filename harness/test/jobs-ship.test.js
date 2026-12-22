import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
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
        assert.deepEqual(input.limits, h.config.limits);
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
    assert.deepEqual(api.updates, [{ number: 7, title: "[Nightshift] Fixture fallback", body: "## What changed\n\nNew feature" }]);
    assert.equal(api.marks, 1);
    assert.deepEqual(h.events.get("card-42:ship-1:05-post-link:pr_ready"), {
        kind: "pr_ready", summary: `PR ready: ${api.pull.html_url}`,
        details: { pr_url: api.pull.html_url, pr_number: 7 }, actor: "harness", idempotency_key: "card-42:ship-1:05-post-link:pr_ready",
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
    assert.deepEqual(h.results[0].blocker, { code: "credentials", detail: "GITHUB_TOKEN is required for shipping" });
});

async function shipReady(t, options = {}) {
    const h = await setupJobs(t);
    const api = await attachApis(t, h, options);
    await h.dispatch("build");
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    return { h, api };
}

test("ship merges the card squash into the integration branch and opens the morning PR", async (t) => {
    const { h, api } = await shipReady(t);
    await h.dispatch("ship");
    const result = h.results.at(-1);
    assert.deepEqual([result.outcome, result.pr_number], ["done", 7]);
    const head = h.get("validation", "checks").head;
    assert.deepEqual(api.merges, [{ merge_method: "squash", sha: head, commit_title: "Fixture (#7)" }]);
    assert.equal(api.pull.merged, true);
    assert.equal(api.morning.base.ref, "main");
    assert.equal(api.morning.head.ref, "agent/integration");
    assert.equal(api.morning.title, "Nightshift: integration -> main");
    assert.equal(api.morning.draft, false);
    assert.match(api.morning.body, /\| \[Nightshift\] Fixture fallback \| \[#7\]\(.*\/pull\/7\) \| 2 \| - \| passed \|/u);
    assert.match(api.morning.body, /## Needs you\n- None/u);
    assert.equal(h.state.readManifest(42, "ship-1").jobVersion, 2);
    await h.dispatch("ship");
    assert.equal(api.merges.length, 1);
    assert.equal(api.opens, 2);
});

test("ship updates an existing morning PR instead of opening another", async (t) => {
    const morning = { number: 8, html_url: "https://example.test/pull/8", title: "old", body: "old", draft: false,
        head: { ref: "agent/integration" }, base: { ref: "main" }, state: "open", merged: false, node_id: "node-8" };
    const { h, api } = await shipReady(t, { morning });
    await h.dispatch("ship");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.deepEqual(api.updates.filter(({ number }) => number === 8).map(({ title }) => title), ["Nightshift: integration -> main"]);
    assert.equal(api.opens, 1);
});

test("ship fails with a needs-you remark when GitHub refuses the merge", async (t) => {
    const { h, api } = await shipReady(t, { mergeStatus: 409 });
    await h.dispatch("ship");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks],
        ["failed", "Could not merge into the integration branch; needs you"]);
    assert.deepEqual(h.results.at(-1).blocker, { code: "merge_conflict", detail: "Could not merge into the integration branch; needs you", step: STEPS[2], links: [{ label: "Pull request", url: api.pull.html_url }] });
});

async function boardServer(t, handle) {
    const server = createServer(handle);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    return `http://127.0.0.1:${server.address().port}`;
}

test("the morning table shows the board card title and attempt rather than the rewritten PR title", async (t) => {
    const { h, api } = await shipReady(t);
    const tasks = {
        Done: [
            { title: "T2: Show the todo count", attempt: 3, run_status: "done", pr_url: "https://github.com/fixture/example/pull/7" },
            { title: "Other repo card", attempt: 1, run_status: "done", pr_url: "https://github.com/other/repo/pull/7" },
        ],
        Blocked: [{ title: "T3: Needs review", attempt: 1, run_status: "needs_you", needs_you_reason: "Gate failed", pr_url: null }],
    };
    h.config.boardUrl = await boardServer(t, (req, res) => {
        assert.equal(req.url, "/api/tasks");
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(tasks));
    });
    await h.dispatch("ship");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(api.pull.title, "[Nightshift] Fixture fallback");
    assert.match(api.morning.body, /\| T2: Show the todo count \| \[#7\]\(.*\/pull\/7\) \| 2 \| 3 \| passed \|/u);
    assert.doesNotMatch(api.morning.body, /Other repo card/u);
    assert.match(api.morning.body, /## Needs you\n- T3: Needs review: Gate failed/u);
});

test("the morning table falls back to the PR title and attempts when the board fetch fails", async (t) => {
    const { h, api } = await shipReady(t);
    h.config.boardUrl = await boardServer(t, (_req, res) => { res.writeHead(500).end(); });
    await h.dispatch("ship");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.match(api.morning.body, /\| \[Nightshift\] Fixture fallback \| \[#7\]\(.*\/pull\/7\) \| 2 \| - \| passed \|/u);
    assert.match(api.morning.body, /## Needs you\n- None/u);
});

test("the morning PR of one project never lists another project's needs-you cards or titles", async (t) => {
    const { h, api } = await shipReady(t);
    h.config = { ...h.config, project: "alpha", projectIsBase: true };
    h.config.boardUrl = await boardServer(t, (req, res) => {
        assert.equal(req.url, "/api/tasks");
        const tasks = {
            Done: [
                { title: "Alpha card", attempt: 3, run_status: "done", project_id: "alpha", pr_url: "https://github.com/fixture/example/pull/7" },
                { title: "Beta card", attempt: 1, run_status: "done", project_id: "beta", pr_url: "https://github.com/fixture/example/pull/7" },
            ],
            Blocked: [
                { title: "Alpha blocked", run_status: "needs_you", needs_you_reason: "Alpha reason", project_id: "alpha" },
                { title: "Beta blocked", run_status: "needs_you", needs_you_reason: "Beta reason", project_id: "beta" },
            ],
        };
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(tasks));
    });
    await h.dispatch("ship");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.match(api.morning.body, /\| Alpha card \| \[#7\]\(.*\/pull\/7\) \| 2 \| 3 \| passed \|/u);
    assert.match(api.morning.body, /## Needs you\n- Alpha blocked: Alpha reason/u);
    assert.doesNotMatch(api.morning.body, /Beta/u);
});
