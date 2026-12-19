import assert from "node:assert/strict";
import { test } from "node:test";
import { createOsvClient } from "../scanner/osv-client.js";

function fakeClient(replies, options = {}) {
    const calls = [];
    const fetch = async (url, { method, headers, body, signal }) => {
        const call = { url, method, headers, body: body && JSON.parse(body), signal };
        calls.push(call);
        const reply = Array.isArray(replies) ? replies.shift() : replies(call);
        if (reply instanceof Error) {
            throw reply;
        }
        assert.ok(reply, "unexpected fetch");
        const { status = 200, body: responseBody } = reply;
        return { ok: status >= 200 && status < 300, status, json: async () => responseBody };
    };
    return { client: createOsvClient({ sleep: async () => {}, ...options, fetch }), calls };
}

function pkg(name, version = "1.0.0") {
    return { name, version };
}

function query(name, version = "1.0.0") {
    return { package: { name, ecosystem: "npm" }, version };
}

function batch(...results) {
    return { body: { results } };
}

function advisories(...ids) {
    return { vulns: ids.map((id) => ({ id, modified: "2025-01-01T00:00:00Z" })) };
}

test("posts the exact npm query without lockfile metadata", async () => {
    const { client, calls } = fakeClient([batch({}, {})]);
    await client.queryBatch([
        { ...pkg("zeta"), direct: true, paths: ["node_modules/zeta"] },
        pkg("@example/alpha", "2.0.0"),
    ]);

    assert.equal(calls.length, 1);
    const { url, method, headers, body, signal } = calls[0];
    assert.equal(url, "https://api.osv.dev/v1/querybatch");
    assert.equal(method, "POST");
    assert.deepEqual(headers, { "content-type": "application/json" });
    assert.deepEqual(body, { queries: [query("zeta"), query("@example/alpha", "2.0.0")] });
    assert.ok(signal instanceof AbortSignal);
});

test("deduplicates name and version pairs in input order and sorts unique IDs", async () => {
    const { client, calls } = fakeClient([batch(advisories("OSV-Z", "OSV-A", "OSV-Z"), {}, advisories("OSV-B"))]);
    const packages = [pkg("zeta"), pkg("alpha"), pkg("zeta"), pkg("zeta", "2.0.0")];

    assert.deepEqual(await client.queryBatch(packages), [
        { ...packages[0], vulnIds: ["OSV-A", "OSV-Z"] },
        { ...packages[1], vulnIds: [] },
        { ...packages[3], vulnIds: ["OSV-B"] },
    ]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body.queries, [query("zeta"), query("alpha"), query("zeta", "2.0.0")]);
});

test("does not fetch an empty batch", async () => {
    const { client, calls } = fakeClient([]);
    assert.deepEqual(await client.queryBatch([]), []);
    assert.equal(calls.length, 0);
});

test("sends chunks in order and merges their results", async () => {
    const { client, calls } = fakeClient([
        batch(advisories("OSV-A"), {}),
        batch({}, advisories("OSV-D")),
        batch(advisories("OSV-E")),
    ], { batchSize: 2 });
    const names = ["a", "b", "c", "d", "e"];
    const ids = [["OSV-A"], [], [], ["OSV-D"], ["OSV-E"]];

    assert.deepEqual(await client.queryBatch(names.map((name) => pkg(name))),
        names.map((name, index) => ({ ...pkg(name), vulnIds: ids[index] })));
    assert.deepEqual(calls.map(({ body }) => body.queries), [
        [query("a"), query("b")],
        [query("c"), query("d")],
        [query("e")],
    ]);
});

test("resends only the query with a page token and merges its advisory IDs", async () => {
    const { client, calls } = fakeClient([
        batch(advisories("OSV-A"), { ...advisories("OSV-Z"), next_page_token: "page-2" }, {}),
        batch(advisories("OSV-B", "OSV-Z")),
    ]);

    assert.deepEqual(await client.queryBatch([pkg("a"), pkg("b"), pkg("c")]), [
        { ...pkg("a"), vulnIds: ["OSV-A"] },
        { ...pkg("b"), vulnIds: ["OSV-B", "OSV-Z"] },
        { ...pkg("c"), vulnIds: [] },
    ]);
    assert.deepEqual(calls.map(({ body }) => body.queries), [
        [query("a"), query("b"), query("c")],
        [{ ...query("b"), page_token: "page-2" }],
    ]);
});

test("stops after 50 rounds when the server keeps returning a token", async () => {
    const { client, calls } = fakeClient(() => batch({ next_page_token: "repeat" }));
    await assert.rejects(client.queryBatch([pkg("a")]), /pagination exceeded 50 rounds/);
    assert.equal(calls.length, 50);
});

test("rejects a response that is missing a query result", async () => {
    const { client, calls } = fakeClient([batch({})]);
    await assert.rejects(client.queryBatch([pkg("a"), pkg("b")]), /unexpected number of querybatch results/);
    assert.equal(calls.length, 1);
});

for (const [label, failure] of [
    ["HTTP 500", { status: 500 }],
    ["HTTP 429", { status: 429 }],
    ["a network error", new Error("network unavailable")],
    ["a timeout", new DOMException("timed out", "TimeoutError")],
]) {
    test(`retries after ${label}`, async () => {
        const { client, calls } = fakeClient([failure, batch(advisories("OSV-A"))]);
        assert.deepEqual(await client.queryBatch([pkg("a")]), [{ ...pkg("a"), vulnIds: ["OSV-A"] }]);
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[0].body, calls[1].body);
        assert.ok(calls.every(({ signal }) => signal instanceof AbortSignal));
        assert.notEqual(calls[0].signal, calls[1].signal);
    });
}

test("backs off for 500ms then 1000ms and reports exhausted retries with a cause", async () => {
    const delays = [];
    const { client, calls } = fakeClient(Array.from({ length: 3 }, () => ({ status: 503 })), {
        sleep: async (ms) => delays.push(ms),
    });

    await assert.rejects(client.queryBatch([pkg("a")]), (error) => {
        assert.equal(error.message, "OSV.dev could not be reached after 3 attempts.");
        assert.ok(error.cause instanceof Error);
        assert.equal(error.cause.message, "OSV.dev returned HTTP 503 for /v1/querybatch.");
        return true;
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [500, 1000]);
});

test("uses custom retry options and preserves the last network error", async () => {
    const lastError = new Error("last network error");
    const delays = [];
    const { client, calls } = fakeClient([new Error("first network error"), lastError], {
        retries: 1,
        retryDelayMs: 25,
        sleep: async (ms) => delays.push(ms),
    });

    await assert.rejects(client.queryBatch([pkg("a")]), (error) => {
        assert.match(error.message, /OSV.dev could not be reached after 2 attempts/);
        assert.equal(error.cause, lastError);
        return true;
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [25]);
});

test("does not retry HTTP 400", async () => {
    const { client, calls } = fakeClient([{ status: 400 }]);
    await assert.rejects(client.queryBatch([pkg("a")]), { message: "OSV.dev returned HTTP 400 for /v1/querybatch." });
    assert.equal(calls.length, 1);
});

test("encodes the advisory ID and shares the request across concurrent and later calls", async () => {
    const id = "OSV/a";
    const advisory = { id, summary: "example summary", affected: [] };
    const { client, calls } = fakeClient([{ body: advisory }], { baseUrl: "https://osv.example.test" });

    const first = client.getVuln(id);
    const second = client.getVuln(id);
    assert.deepEqual(await Promise.all([first, second]), [advisory, advisory]);
    assert.equal(await client.getVuln(id), advisory);
    assert.equal(calls.length, 1);
    const { url, method, body, signal } = calls[0];
    assert.equal(url, "https://osv.example.test/v1/vulns/OSV%2Fa");
    assert.equal(method, "GET");
    assert.equal(body, undefined);
    assert.ok(signal instanceof AbortSignal);
});

test("does not cache a failed advisory request", async () => {
    const id = "OSV-A";
    const advisory = { id };
    const { client, calls } = fakeClient([{ status: 404 }, { body: advisory }]);

    await assert.rejects(client.getVuln(id), { message: "OSV.dev returned HTTP 404 for /v1/vulns/OSV-A." });
    assert.equal(calls.length, 1);
    assert.equal(await client.getVuln(id), advisory);
    assert.equal(calls.length, 2);
});
