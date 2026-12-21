import assert from "node:assert/strict";
import test from "node:test";
import { BoardError, createBoardClient, idempotencyKey, LeaseLostError } from "../lib/board-client.js";

const token = "test-board-token";
const boardUrl = "http://127.0.0.1:1/";

function mock(responses, options = {}) {
    const requests = [];
    const delays = [];
    const board = createBoardClient({
        boardUrl, token, sleep: async (ms) => { delays.push(ms); },
        fetch: async (url, request) => {
            requests.push({ url, ...request });
            const response = responses.shift();
            if (response instanceof Error) throw response;
            return response;
        },
        ...options,
    });
    return { board, requests, delays };
}

const json = (status, body = {}) => Response.json(body, { status });

test("sends JSON and lease credentials on all task routes, and treats claim 204 as idle", async () => {
    const { board, requests } = mock([new Response(null, { status: 204 }), json(200, { hold_requested: true }), ...Array.from({ length: 3 }, () => json(200))]);
    const body = { outcome: "done", idempotency_key: "result-key" };
    const event = { kind: "claim", summary: "Claimed", actor: "harness", idempotency_key: "event-key" };
    assert.equal(await board.claim("holder"), null);
    assert.deepEqual(await board.heartbeat(42, "epoch"), { hold_requested: true });
    await board.result(42, "epoch", body);
    await board.event(42, "epoch", event);
    await board.saveAcceptanceChecks(42, "epoch", ["check"], "accept-key");
    assert.deepEqual(requests.map(({ url }) => new URL(url).pathname), [
        "/api/harness/claim", ...["heartbeat", "result", "events", "acceptance-checks"].map((route) => `/api/harness/tasks/42/${route}`),
    ]);
    assert.deepEqual(requests.map((request) => JSON.parse(request.body)), [
        { holder: "holder" }, {}, body, event, { acceptance_checks: ["check"], idempotency_key: "accept-key" },
    ]);
    for (const [index, request] of requests.entries()) {
        assert.equal(request.method, "POST");
        assert.equal(request.headers.Authorization, `Bearer ${token}`);
        assert.equal(request.headers["X-Lease-Epoch"], index ? "epoch" : undefined);
    }
    assert.equal(idempotencyKey({ card: { id: 42 }, threadId: "build-1.r1", step: "result-2", kind: "done" }), "card-42:build-1.r1:result-2:done");
});

test("retries network errors and 5xx in order, without logging response bodies", async () => {
    const warnings = [];
    const { board, requests, delays } = mock([
        new Error(token), json(503, { error: token }), json(502), json(200, { accepted: true }),
    ], { log: { warn: (...args) => warnings.push(args) } });
    const body = { idempotency_key: "stable" };
    assert.deepEqual(await board.result(42, "epoch", body), { accepted: true });
    assert.deepEqual(delays, [5_000, 20_000, 60_000]);
    assert.ok(requests.every((request) => request.body === JSON.stringify(body)));
    assert.equal(warnings.length, 3);
    assert.ok(!JSON.stringify(warnings).includes(token));
});

test("409 and other client errors are not retried and server messages are redacted", async () => {
    const { board, delays } = mock([json(409), json(400, { error: `bad input: ${token}` }), new Response(null, { status: 403 })]);
    await assert.rejects(board.heartbeat(42, "stale"), LeaseLostError);
    await assert.rejects(board.claim("holder"), (error) => {
        assert.ok(error instanceof BoardError);
        assert.equal(error.status, 400);
        assert.equal(error.message, "Board HTTP 400: bad input: [redacted]");
        return true;
    });
    await assert.rejects(board.claim("holder"), /Board HTTP 403: Request rejected/u);
    assert.deepEqual(delays, []);
});

test("exhausted transport and server retries throw sanitized errors", async () => {
    const { board, delays } = mock([new Error(token), new Error(token), json(500, { error: token }), json(501, { error: token })], {
        retryDelaysMs: [17],
    });
    await assert.rejects(board.claim("holder"), { name: "BoardError", message: "Board request failed" });
    await assert.rejects(board.claim("holder"), { name: "BoardError", status: 501, message: "Board HTTP 501: Server error" });
    assert.deepEqual(delays, [17, 17]);
});
