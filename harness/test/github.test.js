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

function stubFetch(routes) {
    const calls = [];
    const fetch = async (href, init = {}) => {
        const url = new URL(href);
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ method: init.method, url, body });
        const reply = routes({ method: init.method, url, body });
        const status = reply.status ?? 200;
        return { ok: status < 400, status, json: async () => reply.json ?? {} };
    };
    return { fetch, calls };
}

const cardPull = (base, extra = {}) => ({ number, html_url, base: { ref: base }, head: { ref: "agent/task-42" }, merged: false, ...extra });

test("mergePull squashes only card PRs whose base is the integration branch and pins the head SHA", async () => {
    const sha = "a".repeat(40);
    const { fetch, calls } = stubFetch(({ method, url }) => {
        if (method === "GET") return { json: cardPull("agent/integration") };
        return { json: { sha: "b".repeat(40), merged: true } };
    });
    const github = createGitHub({ token, repo: "acme/demo", fetch, baseBranch: "main", integrationBranch: "agent/integration" });
    const result = await github.mergePull({ number, sha, title: "Card (#17)" });
    assert.equal(result.sha, "b".repeat(40));
    const merge = calls.at(-1);
    assert.equal(merge.method, "PUT");
    assert.equal(merge.url.pathname, `${pulls}/${number}/merge`);
    assert.deepEqual(merge.body, { merge_method: "squash", sha, commit_title: "Card (#17)" });
});

test("mergePull refuses any PR whose base is main, and never calls the merge endpoint", async () => {
    for (const base of ["main", "release"]) {
        const { fetch, calls } = stubFetch(() => ({ json: cardPull(base) }));
        const github = createGitHub({ token, repo: "acme/demo", fetch, baseBranch: "main", integrationBranch: "agent/integration" });
        await assert.rejects(github.mergePull({ number, sha: "c".repeat(40), title: "x" }), (error) => error instanceof GitHubError);
        assert.ok(calls.every(({ method }) => method === "GET"));
    }
});

test("mergePull maps 405 and 409 to MergeRejectedError and returns the merged SHA on a re-run", async () => {
    for (const status of [405, 409]) {
        const { fetch } = stubFetch(({ method }) => method === "GET" ? { json: cardPull("agent/integration") } : { status, json: { message: "nope" } });
        const github = createGitHub({ token, repo: "acme/demo", fetch, baseBranch: "main", integrationBranch: "agent/integration" });
        await assert.rejects(github.mergePull({ number, sha: "d".repeat(40), title: "x" }), { name: "MergeRejectedError", status });
    }
    const { fetch, calls } = stubFetch(() => ({ json: cardPull("agent/integration", { merged: true, merge_commit_sha: "e".repeat(40) }) }));
    const github = createGitHub({ token, repo: "acme/demo", fetch, baseBranch: "main", integrationBranch: "agent/integration" });
    assert.deepEqual(await github.mergePull({ number, sha: "d".repeat(40), title: "x" }), { merge_commit_sha: "e".repeat(40) });
    assert.ok(calls.every(({ method }) => method === "GET"));
});

test("findPull filters by base and listMergedInto returns merged PRs into the base newest first", async () => {
    const merged = (n, at) => ({ number: n, base: { ref: "agent/integration" }, merged_at: at, html_url, title: `PR ${n}` });
    const { fetch } = stubFetch(({ url }) => {
        if (url.pathname === pulls && url.searchParams.get("state") === "open") {
            return { json: [cardPull("main"), cardPull("agent/integration")] };
        }
        if (url.pathname === pulls && url.searchParams.get("state") === "closed") {
            return { json: [merged(1, "2026-12-20T01:00:00Z"), { ...merged(2, "2026-12-21T01:00:00Z"), base: { ref: "main" } }, merged(3, "2026-12-21T02:00:00Z"), { ...merged(4, null) }] };
        }
        return { json: {} };
    });
    const github = createGitHub({ token, repo: "acme/demo", fetch, baseBranch: "main", integrationBranch: "agent/integration" });
    assert.equal((await github.findPull({ branch: "agent/task-42", base: "agent/integration" })).base.ref, "agent/integration");
    assert.equal(await github.findPull({ branch: "agent/task-42", base: "release" }), null);
    const rows = await github.listMergedInto({ base: "agent/integration", since: "2026-12-20T12:00:00+00:00" });
    assert.deepEqual(rows.map(({ number: n }) => n), [3]);
    const all = await github.listMergedInto({ base: "agent/integration" });
    assert.deepEqual(all.map(({ number: n }) => n), [3, 1]);
});

const apiUrl = "https://api.example.test";

test("listRunsForSha and listJobs query the head SHA and latest attempt, and reject a reply without the list", async () => {
    const sha = "a".repeat(40);
    const { fetch, calls } = stubFetch(({ url }) => {
        if (url.pathname === "/repos/acme/demo/actions/runs") return { json: { workflow_runs: [{ id: 9 }] } };
        if (url.pathname === "/repos/acme/demo/actions/runs/9/jobs") return { json: { jobs: [{ id: 77 }] } };
        return { json: { jobs: "garbage" } };
    });
    const github = createGitHub({ token, repo: "acme/demo", fetch, apiUrl });
    assert.deepEqual(await github.listRunsForSha({ sha }), [{ id: 9 }]);
    assert.deepEqual(await github.listJobs({ runId: 9 }), [{ id: 77 }]);
    assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { head_sha: sha, event: "pull_request", per_page: "100" });
    assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { filter: "latest", per_page: "100" });
    await assert.rejects(github.listJobs({ runId: "9/../10" }), /Invalid run id/u);
    await assert.rejects(github.listJobs({ runId: 10 }), /Invalid job list response/u);
});

test("jobLog reads the API with the token, follows the redirect without it, and caps the download at 2 MB", async () => {
    const calls = [];
    const fetch = async (href, init) => {
        calls.push({ href, init });
        if (href.endsWith("/actions/jobs/7/logs")) {
            return new Response(null, { status: 302, headers: { location: "https://logs.example.test/job-7.txt?sig=1" } });
        }
        return new Response("x".repeat(3 * 1024 * 1024));
    };
    const github = createGitHub({ token, repo: "acme/demo", fetch, apiUrl });
    assert.equal((await github.jobLog({ jobId: 7 })).length, 2 * 1024 * 1024);
    assert.deepEqual(calls.map(({ init }) => init.redirect), ["manual", "manual"]);
    assert.equal(calls[0].href, `${apiUrl}/repos/acme/demo/actions/jobs/7/logs`);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${token}`);
    assert.equal(calls[1].href, "https://logs.example.test/job-7.txt?sig=1");
    assert.equal(calls[1].init.headers?.Authorization, undefined);
});

test("a log redirect must be https (loopback http only) and may not carry the token, and nothing is fetched from a refused target", async () => {
    const refused = ["http://logs.example.test/job-7.txt", "https://user:pass@logs.example.test/job-7.txt", `https://logs.example.test/job-7.txt?token=${token}`];
    for (const location of refused) {
        const calls = [];
        const fetch = async (href) => {
            calls.push(href);
            return new Response(null, { status: 302, headers: { location } });
        };
        const github = createGitHub({ token, repo: "acme/demo", fetch, apiUrl });
        await assert.rejects(github.jobLog({ jobId: 7 }), GitHubError);
        assert.equal(calls.length, 1);
    }
});

// Like a real download's socket, a ref'd timer keeps the event loop alive while the fetch is pending, and it is
// cleared as soon as the signal aborts. An unref'd AbortSignal.timeout alone leaves nothing holding the loop open.
function stalledDownload(signal) {
    return new Promise((_, reject) => {
        const handle = setTimeout(() => reject(new Error("the download was never aborted")), 3_000);
        signal.addEventListener("abort", () => {
            clearTimeout(handle);
            reject(signal.reason);
        }, { once: true });
    });
}

test("a stalled log download is abandoned at the timeout without leaking the token", async () => {
    const calls = [];
    const fetch = (_href, init) => {
        calls.push(init);
        if (calls.length === 1) return Promise.resolve(new Response(null, { status: 302, headers: { location: "https://logs.example.test/job-7.txt" } }));
        return stalledDownload(init.signal);
    };
    const github = createGitHub({ token, repo: "acme/demo", fetch, apiUrl, logTimeoutMs: 20 });
    await assert.rejects(github.jobLog({ jobId: 7 }), (error) => error instanceof GitHubError && !error.stack.includes(token));
    assert.equal(calls[1].signal.aborted, true);
});

test("a request that gets no answer is abandoned at the request timeout and fails without a status", async () => {
    const calls = [];
    const fetch = (_href, init) => {
        calls.push(init);
        return stalledDownload(init.signal);
    };
    const github = createGitHub({ token, repo: "acme/demo", fetch, apiUrl, requestTimeoutMs: 20 });
    await assert.rejects(github.findPull({ branch: "agent/task-1", base: "agent/integration" }),
        (error) => error instanceof GitHubError && error.status === undefined && error.message === "GitHub: Request failed" && !error.stack.includes(token));
    assert.equal(calls[0].signal.aborted, true);
});

test("a response whose body stalls is abandoned at the request timeout as a failed request", async () => {
    const calls = [];
    const fetch = (_href, init) => {
        calls.push(init);
        const body = new ReadableStream({ start: (controller) => stalledDownload(init.signal).catch((error) => controller.error(error)) });
        return Promise.resolve(new Response(body, { status: 200 }));
    };
    const github = createGitHub({ token, repo: "acme/demo", fetch, apiUrl, requestTimeoutMs: 20 });
    await assert.rejects(github.findPull({ branch: "agent/task-1", base: "agent/integration" }),
        (error) => error instanceof GitHubError && error.status === undefined && error.message === "GitHub: Request failed");
    assert.equal(calls[0].signal.aborted, true);
});

test("a GitHub server error or failed request is transient, a rate limit is an outage, and other refusals are not", async () => {
    const findPull = (fetch) => createGitHub({ token, repo: "acme/demo", fetch }).findPull({ branch: "agent/task-42", base: "main" });
    await assert.rejects(findPull(stubFetch(() => ({ status: 503 })).fetch), { status: 503, failureKind: "transient" });
    await assert.rejects(findPull(stubFetch(() => ({ status: 429 })).fetch), { status: 429, failureKind: "outage" });
    await assert.rejects(findPull(stubFetch(() => ({ status: 403, json: { message: "API rate limit exceeded" } })).fetch),
        { status: 403, failureKind: "outage" });
    await assert.rejects(findPull(stubFetch(() => ({ status: 403, json: { message: "Resource not accessible" } })).fetch),
        { status: 403, failureKind: null });
    await assert.rejects(findPull(async () => { throw new TypeError("fetch failed"); }), { failureKind: "transient", source: "github" });
});
