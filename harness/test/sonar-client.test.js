import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createReplaySonarClient, createSonarClient, sonarFilename } from "../lib/sonar-client.js";
import { stripSonarHtml } from "../lib/sonar-text.js";

const json = (body) => new Response(JSON.stringify(body));
const response = (status) => new Response("secret response body", { status });
const pr = 123;
const projectKey = "space & org_app";
const fileKey = `${projectKey}:src/some file.js`;
const ruleKey = "javascript:S1481";

const routes = [
    ["gate", [pr], "qualitygates/project_status", { projectKey, pullRequest: "123" }],
    ["issues", [pr], "issues/search", {
        componentKeys: projectKey, pullRequest: "123", resolved: "false", ps: "100", additionalFields: "rules", p: "1",
    }],
    ["hotspots", [pr], "hotspots/search", { projectKey, pullRequest: "123", status: "TO_REVIEW" }],
    ["hotspot", ["hot&1"], "hotspots/show", { hotspot: "hot&1" }],
    ["measures", [pr], "measures/component_tree", {
        component: projectKey, pullRequest: "123", qualifiers: "FIL", metricKeys: "new_coverage,new_uncovered_lines,new_duplicated_lines",
    }],
    ["sourceLines", [fileKey, pr], "sources/lines", { key: fileKey, pullRequest: "123" }],
    ["duplications", [fileKey, pr], "duplications/show", { key: fileKey, pullRequest: "123" }],
    ["rule", [ruleKey], "rules/show", { key: ruleKey, organization: "the org" }],
];

test("the live client uses GET, encoded Sonar query parameters, and optional Bearer auth", async () => {
    const calls = [];
    const bodies = routes.map(([name]) => ({ untouched: name }));
    bodies[0] = { projectStatus: { status: "OK", conditions: [], ignored: true } };
    bodies[1] = { issues: [], rules: [], paging: { pageIndex: 1, pageSize: 100, total: 0 } };
    const client = createSonarClient({
        projectKey, organization: "the org", token: "mock-token",
        fetch: async (url, opts) => { calls.push({ url: new URL(url), opts }); return json(bodies[calls.length - 1]); },
    });
    for (const [index, [name, args, path, query]] of routes.entries()) {
        const result = await client[name](...args);
        const { url, opts } = calls[index];
        assert.equal(url.origin, "https://sonarqube.us");
        assert.equal(url.pathname, `/api/${path}`);
        assert.deepEqual(Object.fromEntries(url.searchParams), query);
        assert.equal(opts.method, "GET");
        assert.ok(opts.signal instanceof AbortSignal);
        assert.equal(new Headers(opts.headers).get("authorization"), "Bearer mock-token");
        assert.deepEqual(result, name === "gate" ? { status: "OK", conditions: [] } : bodies[index]);
    }
    const anonymous = createSonarClient({
        baseUrl: "https://mock.example/sonar/",
        fetch: async (url, opts) => {
            assert.equal(new URL(url).pathname, "/sonar/api/rules/show");
            assert.equal(new Headers(opts.headers).has("authorization"), false);
            return json({ rule: { key: ruleKey } });
        },
    });
    assert.deepEqual(await anonymous.rule(ruleKey), { rule: { key: ruleKey } });
});

test("issues aggregate rules and issues in order and stop after at most five pages", async () => {
    for (const total of [201, 900]) {
        const pages = [];
        const client = createSonarClient({
            projectKey,
            fetch: async (url) => {
                const page = Number(new URL(url).searchParams.get("p"));
                pages.push(page);
                const paging = total === 201 ? { paging: { pageIndex: page, pageSize: 100, total } } : { p: page, ps: 100, total };
                return json({
                    ...paging, issues: [{ key: `issue-${page}` }, { key: "common" }],
                    rules: [{ key: "shared", name: "Common rule" }, { key: `rule-${page}`, name: `Rule ${page}` }],
                });
            },
        });
        const data = await client.issues(pr);
        const expected = total === 201 ? [1, 2, 3] : [1, 2, 3, 4, 5];
        assert.deepEqual(pages, expected);
        assert.deepEqual(data.issues.map(({ key }) => key), ["issue-1", "common", ...expected.slice(1).map((page) => `issue-${page}`)]);
        assert.deepEqual(data.rules.map(({ key }) => key), ["shared", ...expected.map((page) => `rule-${page}`)]);
        assert.equal(data.paging?.total ?? data.total, total);
    }
});

test("retries transport, rate limit and 5xx failures with the injected backoff", async () => {
    const delays = [];
    let requests = 0;
    const client = createSonarClient({
        fetch: async () => {
            requests++;
            if (requests === 1) {
                throw new Error("sensitive network trace");
            }
            return [response(429), response(503), json({ rule: { key: ruleKey } })][requests - 2];
        },
        sleep: async (ms) => { delays.push(ms); },
    });
    assert.deepEqual(await client.rule(ruleKey), { rule: { key: ruleKey } });
    assert.deepEqual(delays, [5000, 20_000, 60_000]);
    assert.equal(requests, 4);
});

test("retries timeouts while fetching or reading a Sonar response with a fresh signal", async () => {
    const timeout = new DOMException("Request timed out", "TimeoutError");
    const signals = [];
    const delays = [];
    const client = createSonarClient({
        fetch: async (_url, { signal }) => {
            signals.push(signal);
            if (signals.length === 1) {
                throw timeout;
            }
            if (signals.length === 2) {
                return { ok: true, status: 200, json: async () => { throw timeout; } };
            }
            return json({ rule: { key: ruleKey } });
        },
        sleep: async (ms) => { delays.push(ms); },
    });
    assert.deepEqual(await client.rule(ruleKey), { rule: { key: ruleKey } });
    assert.deepEqual(delays, [5_000, 20_000]);
    assert.equal(new Set(signals).size, 3);
});

test("a 404 on a per-PR file endpoint is retried until Sonar has indexed the PR", async () => {
    const delays = [];
    const replies = [response(404), json({ sources: [{ line: 1, lineHits: 0, isNew: true }] })];
    const client = createSonarClient({
        projectKey,
        fetch: async () => replies.shift(),
        sleep: async (ms) => { delays.push(ms); },
    });
    assert.deepEqual(await client.sourceLines(fileKey, pr), { sources: [{ line: 1, lineHits: 0, isNew: true }] });
    assert.deepEqual(delays, [5_000]);
});

test("a 404 on project_status is not retried", async () => {
    let requests = 0;
    const delays = [];
    const client = createSonarClient({
        projectKey,
        fetch: async () => { requests++; return response(404); },
        sleep: async (ms) => { delays.push(ms); },
    });
    await assert.rejects(client.gate(pr), { message: "Sonar api/qualitygates/project_status: HTTP 404" });
    assert.equal(requests, 1);
    assert.deepEqual(delays, []);
});

test("errors report only a fixed endpoint and safe reason", async () => {
    for (const [status, attempts] of [[403, 1], [429, 4], [503, 4]]) {
        let requests = 0;
        const client = createSonarClient({
            token: "sensitive token", projectKey: "sensitive query",
            fetch: async () => { requests++; return response(status); }, sleep: async () => {},
        });
        await assert.rejects(client.issues(pr), { message: `Sonar api/issues/search: HTTP ${status}` });
        assert.equal(requests, attempts);
    }
    const offline = createSonarClient({ fetch: async () => { throw new Error("secret URL"); }, sleep: async () => {} });
    await assert.rejects(offline.rule(ruleKey), { message: "Sonar api/rules/show: network error" });
    const html = createSonarClient({ fetch: async () => response(200) });
    await assert.rejects(html.gate(pr), { message: "Sonar api/qualitygates/project_status: invalid JSON (HTTP 200)" });
});

test("replay loads the keyed recording files and shares the recorder filename convention", async (t) => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "sonar-replay-"));
    t.after(() => rm(fixtureDir, { recursive: true, force: true }));
    const recordings = [
        ["gate", [], "gate.json", "gate.json"],
        ["issues", [], "issues.json", "issues.json"],
        ["hotspots", [], "hotspots.json", "hotspots.json"],
        ["measures", [], "measures.json", "measures.json"],
        ["sourceLines", ["project:src/nested/file.js"], "lines-project_src_nested_file.js.json", "lines.json"],
        ["duplications", ["project:src/nested/file.js"], "dups-project_src_nested_file.js.json", "dups.json"],
        ["rule", [ruleKey], "rule-javascript_S1481.json", "rule-javascript_S1481.json"],
    ];
    const replay = createReplaySonarClient(fixtureDir);
    const captures = new URL("../../evals/gatekeeper/fixtures/_shapes/", import.meta.url);
    for (const [method, args, filename, capture] of recordings) {
        await copyFile(new URL(capture, captures), join(fixtureDir, filename));
        assert.equal(typeof await replay[method](...args), "object");
    }
    assert.deepEqual(await replay.gate(pr), { status: "NONE", conditions: [] });
    assert.deepEqual(await createReplaySonarClient({ fixtureDir }).gate(pr), await replay.gate(pr));
    assert.equal((await replay.sourceLines("project:src/nested/file.js", pr)).sources[0].lineHits, 1);
    assert.equal((await replay.rule(ruleKey)).rule.key, ruleKey);
    const detail = { key: "hot_123", extra: "wire data" };
    await writeFile(join(fixtureDir, "hotspot-hot_123.json"), JSON.stringify(detail));
    assert.deepEqual(await replay.hotspot(detail.key), detail);
    assert.equal(sonarFilename("hotspot", detail.key), "hotspot-hot_123.json");
    assert.equal(sonarFilename("rule", ruleKey), "rule-javascript_S1481.json");
    for (const kind of ["lines", "dups"]) {
        assert.equal(sonarFilename(kind, "org:project:src/nested/file.js"), `${kind}-org_project_src_nested_file.js.json`);
    }
    await assert.rejects(replay.hotspot("missing"), { message: "Sonar hotspot: unable to read fixture" });
    await assert.rejects(replay.hotspot("../../escape"), { message: "Invalid Sonar fixture key." });
    await writeFile(join(fixtureDir, "gate.json"), JSON.stringify({ status: "ERROR", conditions: [{ status: "ERROR" }] }));
    assert.deepEqual(await replay.gate(pr), { status: "ERROR", conditions: [{ status: "ERROR" }] });
});

test("replay falls back to legacy component filenames only when the new file is absent", { skip: process.platform === "win32" }, async (t) => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "sonar-legacy-"));
    t.after(() => rm(fixtureDir, { recursive: true, force: true }));
    const replay = createReplaySonarClient(fixtureDir);
    const key = "project:src/file.js";
    for (const [kind, method] of [["lines", "sourceLines"], ["dups", "duplications"]]) {
        await writeFile(join(fixtureDir, `${kind}-project:src_file.js.json`), '{"legacy":true}');
        assert.deepEqual(await replay[method](key), { legacy: true });
        const current = join(fixtureDir, sonarFilename(kind, key));
        await writeFile(current, '{"legacy":false}');
        assert.deepEqual(await replay[method](key), { legacy: false });
        await writeFile(current, "not JSON");
        await assert.rejects(replay[method](key), { message: `Sonar ${kind}: invalid fixture JSON` });
    }
});

test("shared Sonar text helper preserves code text, decodes entities once and handles absent HTML", () => {
    const input = "<p>Review <code>x &lt; y &amp;&amp; y &gt; z</code>.</p><pre>  &quot;&apos;&#39;&#x1f4a1;</pre><!-- ignore -->";
    assert.equal(stripSonarHtml(input), "Review x < y && y > z.\n\n  \"''💡");
    assert.equal(stripSonarHtml("&amp;lt; &#0; &#x110000; &unknown;"), "&lt; &#0; &#x110000; &unknown;");
    assert.equal(stripSonarHtml(undefined), "");
});

test("Sonar network errors and server errors that survive the retries are transient, and client errors are not", async () => {
    const sleep = async () => {};
    const client = (reply) => createSonarClient({ projectKey, organization: "the org", token: "mock-token", sleep, fetch: async () => reply() });
    await assert.rejects(client(() => { throw new TypeError("fetch failed"); }).gate(pr), { failureKind: "transient", source: "sonar" });
    await assert.rejects(client(() => response(503)).gate(pr), { failureKind: "transient" });
    await assert.rejects(client(() => response(429)).gate(pr), { failureKind: "transient" });
    await assert.rejects(client(() => response(400)).gate(pr), { failureKind: null });
    await assert.rejects(client(() => response(404)).sourceLines(fileKey, pr), { failureKind: null });
});

test("projectGate reads the gate of the main branch, without a pull request", async () => {
    const calls = [];
    const client = createSonarClient({
        projectKey, token: "mock-token",
        fetch: async (url) => {
            calls.push(new URL(url));
            return json({ projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR" }] } });
        },
    });
    assert.deepEqual(await client.projectGate(), { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR" }] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, "/api/qualitygates/project_status");
    assert.equal(calls[0].searchParams.get("projectKey"), projectKey);
    assert.equal(calls[0].searchParams.has("pullRequest"), false);
});

test("an HTTP error keeps its status and is not retried, so a credential problem can be told from an outage", async () => {
    const client = createSonarClient({
        projectKey, token: "mock-token", fetch: async () => response(401),
        sleep: async () => { throw new Error("A credential error must not be retried"); },
    });
    await assert.rejects(client.projectGate(), (error) => error.status === 401 && !error.message.includes("secret response body"));
});
