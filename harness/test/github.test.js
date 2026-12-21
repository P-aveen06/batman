import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGitHub, GitHubError } from "../lib/github.js";
import { createRunLog, RUN_EVENTS } from "../lib/run-log.js";

const token = "ghp_fixture_github_value";
const pulls = "/repos/acme/demo/pulls";
const number = 17;
const html_url = `https://github.com/acme/demo/pull/${number}`;

async function fixture(t, route) {
    const dir = mkdtempSync(join(tmpdir(), "harness-github-"));
    const file = join(dir, "run-log.jsonl");
    const log = createRunLog({ file, sha: "fixture-head" });
    const calls = [];
    const failures = [];
    const server = createServer(async (req, res) => {
        try {
            let text = "";
            for await (const chunk of req) text += chunk;
            const call = { method: req.method, url: new URL(req.url, "http://127.0.0.1"), headers: req.headers,
                body: text ? JSON.parse(text) : null };
            calls.push(call);
            const reply = route(call);
            if (reply.disconnect) {
                req.socket.destroy();
                return;
            }
            res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
            res.end(reply.text ?? JSON.stringify(reply.json));
        } catch (error) {
            failures.push(error);
            res.destroy();
        }
    });
    t.after(async () => {
        try {
            await new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections();
            });
            assert.deepEqual(failures, []);
            assert.ok(calls.length > 0);
            for (const { url, headers, body } of calls) {
                assert.equal(headers.authorization, `Bearer ${token}`);
                assert.ok(!url.href.includes(token));
                assert.ok(!JSON.stringify(body).includes(token));
            }
            const text = readFileSync(file, "utf8");
            assert.ok(!text.includes(token));
            const lines = text.trim().split("\n").map((line) => JSON.parse(line));
            assert.ok(lines.length >= 2);
            for (const { ts, sha, event } of lines) {
                assert.ok(Number.isFinite(Date.parse(ts)));
                assert.equal(sha, "fixture-head");
                assert.ok(RUN_EVENTS.includes(event));
            }
        } finally {
            rmSync(dir, { force: true, recursive: true });
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const github = createGitHub({ token, repo: "acme/demo", apiUrl: `http://127.0.0.1:${server.address().port}` });
    const run = async (action) => {
        log.info("step_started", { step: "github" });
        try {
            const result = await action();
            log.info("step_succeeded", { step: "github" });
            return result;
        } catch (error) {
            log.error("step_failed", { step: "github", details: { error: error.message, status: error.status } });
            throw error;
        }
    };
    return { github, calls, run };
}

test("find-or-open reuses an open branch draft and updates only the PR title/body", async (t) => {
    const branch = "work/a+b";
    const input = { branch, base: "main", title: "First title", body: "First body" };
    let pull;
    const { github, calls, run } = await fixture(t, ({ method, url, body }) => {
        if (url.pathname === pulls && method === "GET") {
            const match = url.searchParams.get("head") === `acme:${branch}` && url.searchParams.get("state") === "open";
            return { json: match && pull ? [pull] : [] };
        }
        if (url.pathname === pulls && method === "POST") {
            pull = { number, html_url, draft: body.draft, title: body.title, body: body.body };
            return { status: 201, json: pull };
        }
        assert.equal(url.pathname, `${pulls}/${number}`);
        assert.equal(method, "PATCH");
        pull = { ...pull, ...body };
        return { json: pull };
    });
    const findOrOpen = () => run(async () => (await github.findPull({ branch })) ?? github.openDraftPull(input));
    assert.equal(await run(() => github.findPull({ branch })), null);
    assert.deepEqual(await findOrOpen(), { number, html_url, draft: true, title: input.title, body: input.body });
    assert.deepEqual(await findOrOpen(), pull);
    const changes = { title: "Revised title", body: "Revised body" };
    assert.deepEqual(await run(() => github.updatePull({ number, ...changes })), { number, html_url, draft: true, ...changes });
    assert.deepEqual(calls.map(({ method }) => method), ["GET", "GET", "POST", "GET", "PATCH"]);
    for (const { url } of calls.filter(({ method }) => method === "GET")) {
        assert.deepEqual(Object.fromEntries(url.searchParams), { state: "open", head: `acme:${branch}` });
    }
    assert.deepEqual(calls[2].body, { head: branch, base: input.base, title: input.title, body: input.body, draft: true });
    assert.deepEqual(calls[4].body, changes);
});

test("markReady sends the node ID as a GraphQL variable and is a no-op on an already ready PR", async (t) => {
    const nodeId = 'PR_node"one';
    let draft = true;
    const { github, calls, run } = await fixture(t, ({ method, url }) => {
        if (method === "GET") return { json: { number, draft, node_id: nodeId, html_url } };
        assert.equal(url.pathname, "/graphql");
        draft = false;
        return { json: { data: { markPullRequestReadyForReview: { pullRequest: { number, isDraft: draft, url: html_url } } } } };
    });
    assert.deepEqual(await run(() => github.markReady({ number })), { number, isDraft: false, url: html_url });
    assert.deepEqual(await run(() => github.markReady({ number })), { number, draft: false, node_id: nodeId, html_url });
    assert.deepEqual(calls.map(({ method, url }) => `${method} ${url.pathname}`), [
        `GET ${pulls}/${number}`, "POST /graphql", `GET ${pulls}/${number}`,
    ]);
    assert.deepEqual(calls[1].body.variables, { id: nodeId });
    assert.match(calls[1].body.query, /pullRequestId:\s*\$id/u);
    assert.ok(!calls[1].body.query.includes(nodeId));
});

test("REST, GraphQL and malformed-response errors keep the status but not credentials", async (t) => {
    const replies = [
        { status: 422, json: { message: `Invalid title (${token})` } },
        { status: 502, text: `Bad JSON includes ${token}` },
        { json: { draft: true, node_id: "PR_example" } },
        { json: { errors: [{ message: `Permission denied (${token})` }] } },
        { json: { draft: true, node_id: "PR_example" } },
        { json: { data: { markPullRequestReadyForReview: null } } },
    ];
    const { github, run } = await fixture(t, () => replies.shift() ?? { disconnect: true });
    function expected(status, message) {
        return (error) => {
            assert.ok(error instanceof GitHubError);
            assert.equal(error.status, status);
            assert.match(error.message, message);
            assert.ok(!error.stack.includes(token));
            assert.equal(error.cause, undefined);
            return true;
        };
    }
    await assert.rejects(run(() => github.updatePull({ number, title: "New" })), expected(422, /Invalid title.*\[redacted\]/u));
    await assert.rejects(run(() => github.findPull({ branch: "test" })), expected(502, /Invalid JSON/u));
    await assert.rejects(run(() => github.markReady({ number })), expected(200, /Permission denied.*\[redacted\]/u));
    await assert.rejects(run(() => github.markReady({ number })), expected(200, /Invalid mark-ready response/u));
    await assert.rejects(run(() => github.findPull({ branch: "test" })), expected(undefined, /Request failed/u));
});
