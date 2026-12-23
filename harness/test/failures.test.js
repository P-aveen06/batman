import assert from "node:assert/strict";
import { test } from "node:test";
import {
    ModelProviderHttpError, ModelStreamInterruptedError, ModelStreamStalledError, OmegaRunLimitExceededError,
    OmegaSpendBudgetExceededError, OmegaStructuredOutputError,
} from "@future-agi/omega-core";
import { BoardError } from "../lib/board-client.js";
import { failureInfo, failureKind } from "../lib/failures.js";
import { GitHubError } from "../lib/github.js";
import { CommandTimeoutError } from "../lib/run-shell.js";

const SPENT = "You exceeded your current quota, please check your plan and billing details.";
const RATE = "Model provider opencode failed: 429 Too many requests";
const http = (status, message = `Model provider opencode failed: ${status}`, retryAfterMs = undefined) =>
    new ModelProviderHttpError(message, status, retryAfterMs);
const connectionReset = () => new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });

test("a provider's usage limit is a limit, and so is a rate limit that is long or a spent quota", () => {
    assert.equal(failureKind(http(402)), "limit");
    assert.equal(failureKind(http(429, RATE)), "limit");
    assert.equal(failureKind(http(429, RATE, 120_000)), "limit");
    assert.equal(failureKind(http(429, SPENT, 5_000)), "limit");
});

test("a short refused rate limit is transient, and its wait is carried with the error", () => {
    assert.equal(failureKind(http(429, RATE, 5_000)), "transient");
    assert.equal(failureKind(http(429, RATE, 60_000)), "transient");
    assert.deepEqual(failureInfo(http(429, RATE, 5_000)), { kind: "transient", source: "opencode", retryAfterMs: 5_000 });
});

test("with an OpenAI key, a model failure names OpenAI", (t) => {
    const previous = process.env.MODEL_PROVIDER;
    t.after(() => {
        if (previous === undefined) delete process.env.MODEL_PROVIDER;
        else process.env.MODEL_PROVIDER = previous;
    });
    process.env.MODEL_PROVIDER = "openai";
    assert.deepEqual(failureInfo(http(429, SPENT)), { kind: "limit", source: "openai", retryAfterMs: undefined });
});

test("provider timeouts, conflicts and server errors are transient", () => {
    for (const status of [408, 409, 500, 502, 503, 504, 529]) {
        assert.equal(failureKind(http(status)), "transient", `status ${status}`);
    }
});

test("provider client errors are not tried again", () => {
    for (const status of [400, 401, 403, 404]) {
        assert.equal(failureKind(http(status)), null, `status ${status}`);
    }
});

test("a stalled or interrupted model stream is transient, and so is a fetch cut by a connection error", () => {
    const stalled = new ModelStreamStalledError({ phase: "idle", afterMs: 30_000, providerId: "opencode", attempts: 2 });
    const interrupted = new ModelStreamInterruptedError("opencode", "chat", "stop");
    assert.equal(failureKind(stalled), "transient");
    assert.equal(failureKind(interrupted), "transient");
    assert.equal(failureKind(connectionReset()), "transient");
});

test("a programming error is not tried again, and a wrapper keeps the source of the error it wraps", () => {
    assert.equal(failureKind(new TypeError("Cannot read properties of undefined")), null);
    const wrapped = new Error("wrapped", { cause: new GitHubError(503, "Server error", "transient") });
    assert.deepEqual(failureInfo(wrapped), { kind: "transient", source: "github", retryAfterMs: undefined });
});

test("Omega's own budgets, output failures, run limits and aborts are never tried again", () => {
    const run = { stopReason: "model_call_limit" };
    const errors = [
        new DOMException("The operation was aborted", "AbortError"),
        new OmegaSpendBudgetExceededError({ status: "block", dimension: "tokens", limit: 100, projected: 120 }),
        new OmegaStructuredOutputError({ message: "Model reply is not JSON", kind: "parse", errors: ["not json"], run }),
        new OmegaRunLimitExceededError({ code: "OMEGA_MODEL_CALL_LIMIT", limit: 3, attempted: 4, turn: 4 }),
    ];
    for (const error of errors) {
        assert.equal(failureKind(error), null, error.name);
    }
});

test("our own errors decide for themselves, including when the answer is no", () => {
    assert.deepEqual(failureInfo(new BoardError(503, "Server error", "transient")), { kind: "transient", source: "board", retryAfterMs: undefined });
    assert.equal(failureKind(new BoardError(404, "Not found")), null);
    assert.equal(failureKind(new GitHubError(403, "API rate limit exceeded", "outage")), "outage");
    assert.equal(failureKind(new CommandTimeoutError("Git fetch", 1_000, { failureKind: "transient", source: "git" })), "transient");
    assert.equal(failureKind(new CommandTimeoutError("Git status", 1_000)), null);
});

test("an own kind that is not one of the three is ignored", () => {
    assert.equal(failureKind(Object.assign(new Error("odd"), { failureKind: "fatal" })), null);
});

test("the strongest kind anywhere in the causes and aggregate errors wins", () => {
    const transient = new BoardError(503, "Server error", "transient");
    const outage = new GitHubError(403, "API rate limit exceeded", "outage");
    assert.equal(failureKind(new Error("wrapped", { cause: transient })), "transient");
    assert.equal(failureKind(new AggregateError([transient, outage], "both")), "outage");
    assert.equal(failureKind(new AggregateError([outage, new Error("wrap", { cause: http(402) })], "all")), "limit");
    assert.deepEqual(failureInfo(new Error("outer", { cause: outage })), { kind: "outage", source: "github", retryAfterMs: undefined });
});

test("a cycle of causes is walked once, and a chain deeper than the walk's limit is not searched", () => {
    const first = new Error("first");
    first.cause = new Error("second", { cause: first });
    assert.equal(failureKind(first), null);
    let deep = new BoardError(503, "Server error", "transient");
    for (let depth = 0; depth < 20; depth++) deep = new Error("wrap", { cause: deep });
    assert.equal(failureKind(deep), null);
    let shallow = new BoardError(503, "Server error", "transient");
    for (let depth = 0; depth < 3; depth++) shallow = new Error("wrap", { cause: shallow });
    assert.equal(failureKind(shallow), "transient");
});

test("values that are not errors have no kind", () => {
    for (const value of [undefined, null, "fetch failed", 503]) {
        assert.equal(failureKind(value), null, String(value));
    }
});
