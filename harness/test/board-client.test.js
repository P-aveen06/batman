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

test("tasks reads the public task list without a token and returns the cards as one array", async () => {
    const cards = [{ id: 1, column: "todo", run_status: "idle" }, { id: 2, column: "build", run_status: "queued" }];
    const { board, requests, delays } = mock([json(200, { todo: [cards[0]], build: [cards[1]], on_hold: [] })]);
    assert.deepEqual(await board.tasks(), cards);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "http://127.0.0.1:1/api/tasks");
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].redirect, "error");
    assert.equal(requests[0].headers, undefined);
    assert.ok(requests[0].signal instanceof AbortSignal);
    assert.deepEqual(delays, []);
});

test("tasks rejects a body that is not an object of card arrays", async () => {
    const bodies = [[], null, "cards", { build: {} }, { build: [null] }, { build: [{ column: "build" }] }];
    for (const body of bodies) {
        const { board } = mock([json(200, body)]);
        await assert.rejects(board.tasks(), { name: "BoardError", message: "Unexpected task list" });
    }
});

test("tasks makes one attempt and reports HTTP and transport errors like other calls", async () => {
    const { board, requests, delays } = mock([json(503, { error: token }), new Error(token)]);
    await assert.rejects(board.tasks(), { name: "BoardError", status: 503, message: "Board HTTP 503: Server error" });
    await assert.rejects(board.tasks(), { name: "BoardError", message: "Board request failed" });
    assert.equal(requests.length, 2);
    assert.deepEqual(delays, []);
});

test("tasks stops when the caller aborts", async () => {
    const board = createBoardClient({
        boardUrl, token,
        fetch: (_url, request) => new Promise((_resolve, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
        }),
    });
    const controller = new AbortController();
    const pending = board.tasks(controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "BoardError", message: "Board request failed" });
});

test("exhausted transport and server retries throw sanitized errors", async () => {
    const { board, delays } = mock([new Error(token), new Error(token), json(500, { error: token }), json(501, { error: token })], {
        retryDelaysMs: [17],
    });
    await assert.rejects(board.claim("holder"), { name: "BoardError", message: "Board request failed" });
    await assert.rejects(board.claim("holder"), { name: "BoardError", status: 501, message: "Board HTTP 501: Server error" });
    assert.deepEqual(delays, [17, 17]);
});

test("claim sends the project ids only when they are given", async () => {
    const { board, requests } = mock([new Response(null, { status: 204 }), new Response(null, { status: 204 })]);
    assert.equal(await board.claim("holder", ["alpha", "beta"]), null);
    assert.equal(await board.claim("holder", null), null);
    assert.deepEqual(requests.map((request) => JSON.parse(request.body)), [{ holder: "holder", projects: ["alpha", "beta"] }, { holder: "holder" }]);
});

// Each attempt either times out at its own limit, which the test fires by hand, or gets the next response.
function timedBoard(outcomes) {
    const timeouts = [];
    const delays = [];
    const client = createBoardClient({
        boardUrl, token, sleep: async (ms) => { delays.push(ms); },
        timeoutSignal: (ms) => {
            const controller = new AbortController();
            timeouts.push({ ms, controller });
            return controller.signal;
        },
        fetch: async (_url, request) => {
            const outcome = outcomes.shift();
            if (outcome !== "timeout") return outcome;
            timeouts.at(-1).controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
            throw request.signal.reason;
        },
    });
    return { client, timeouts, delays };
}

test("a claim attempt that times out is retried after 5 s, and each attempt has its own 30 s limit", async () => {
    const { client, timeouts, delays } = timedBoard(["timeout", json(200, { id: 42 })]);
    assert.deepEqual(await client.claim("holder"), { id: 42 });
    assert.deepEqual(timeouts.map(({ ms }) => ms), [30_000, 30_000]);
    assert.deepEqual(delays, [5_000]);
});

test("a heartbeat has a 20 s limit per attempt and one retry after 5 s, then fails as a request failure", async () => {
    const { client, timeouts, delays } = timedBoard(["timeout", "timeout"]);
    await assert.rejects(client.heartbeat(42, "epoch"), { name: "BoardError", message: "Board request failed" });
    assert.deepEqual(timeouts.map(({ ms }) => ms), [20_000, 20_000]);
    assert.deepEqual(delays, [5_000]);
});

test("a heartbeat whose retry answers returns the answer", async () => {
    const { client, timeouts, delays } = timedBoard(["timeout", json(200, { hold_requested: false })]);
    assert.deepEqual(await client.heartbeat(42, "epoch"), { hold_requested: false });
    assert.deepEqual(timeouts.map(({ ms }) => ms), [20_000, 20_000]);
    assert.deepEqual(delays, [5_000]);
});

test("a task list read that times out gets one 10 s attempt and no retry", async () => {
    const { client, timeouts, delays } = timedBoard(["timeout"]);
    await assert.rejects(client.tasks(), { name: "BoardError", message: "Board request failed" });
    assert.deepEqual(timeouts.map(({ ms }) => ms), [10_000]);
    assert.deepEqual(delays, []);
});

test("a caller's abort stops a health check at once, and the attempt is not retried", async () => {
    const requests = [];
    const delays = [];
    const client = createBoardClient({
        boardUrl, token, sleep: async (ms) => { delays.push(ms); },
        fetch: (_url, request) => {
            requests.push(request);
            return new Promise((_resolve, reject) => {
                request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
            });
        },
    });
    const controller = new AbortController();
    const pending = client.health({ status: "ok" }, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "BoardError", message: "Board request failed" });
    assert.equal(requests.length, 1);
    assert.deepEqual(delays, []);
});

test("a board server error or failed request is transient after the retries, and a refusal or a lost lease is not", async () => {
    await assert.rejects(mock([json(503), json(503), json(503), json(503)]).board.claim("holder"),
        { name: "BoardError", status: 503, failureKind: "transient" });
    await assert.rejects(mock([new Error(token), new Error(token), new Error(token), new Error(token)]).board.claim("holder"),
        { name: "BoardError", failureKind: "transient" });
    await assert.rejects(mock([json(404, { error: "Not found" })]).board.claim("holder"), { name: "BoardError", status: 404, failureKind: null });
    await assert.rejects(mock([json(409, {})]).board.claim("holder"), { name: "LeaseLostError", failureKind: null });
});
