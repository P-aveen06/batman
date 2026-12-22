import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelProviderHttpError, ModelStreamStalledError } from "@future-agi/omega-core";
import { BoardError } from "../lib/board-client.js";
import { failureDetail, failureInfo } from "../lib/failures.js";
import { GitHubError } from "../lib/github.js";
import { TirionFailedError } from "../lib/tirion.js";

const RATE = "Model provider opencode failed: 429 Too many requests";
const http = (status, message = `Model provider opencode failed: ${status}`, retryAfterMs = undefined) =>
    new ModelProviderHttpError(message, status, retryAfterMs);
const THREE_HOURS_MS = 3 * 60 * 60_000;

test("each failure asks for one wait: a usage limit, a server that answered, or a connection that failed", () => {
    assert.equal(failureDetail(http(402)).code, "usage_limit");
    assert.equal(failureDetail(http(503)).code, "service_down");
    assert.equal(failureDetail(new ModelStreamStalledError({ phase: "idle", afterMs: 30_000, providerId: "opencode", attempts: 2 })).code, "network");
    assert.equal(failureDetail(new BoardError(undefined, "Board request failed", "transient")).code, "network");
    assert.equal(failureDetail(new GitHubError(403, "API rate limit exceeded", "outage")).code, "service_down");
    assert.equal(failureDetail(new TirionFailedError("stopped", { failureKind: "outage", waitCode: "network" })).code, "network");
});

test("a 429 from opencode is a usage limit when it asks for a long wait, and a server answer when it is retried", () => {
    assert.equal(failureDetail(http(429, RATE, THREE_HOURS_MS)).code, "usage_limit");
    const short = failureDetail(http(429, RATE, 5_000));
    assert.deepEqual([short.kind, short.code], ["transient", "service_down"]);
});

test("a 429 from GitHub is an outage that answered, and a 429 from Tirion is its limit", () => {
    const github = failureDetail(new GitHubError(429, "Too many requests", "outage"));
    assert.deepEqual([github.kind, github.source, github.code], ["outage", "github", "service_down"]);
    const tirion = failureDetail(new TirionFailedError("limit", { failureKind: "limit", waitCode: "usage_limit" }));
    assert.deepEqual([tirion.kind, tirion.source, tirion.code], ["limit", "chatgpt", "usage_limit"]);
});

test("failure info keeps its three fields, and a Tirion failure has no retry-after", () => {
    assert.deepEqual(failureInfo(http(402)), { kind: "limit", source: "opencode", retryAfterMs: undefined });
    assert.deepEqual(failureInfo(new TirionFailedError("limit", { failureKind: "limit" })), {
        kind: "limit", source: "chatgpt", retryAfterMs: undefined,
    });
    assert.deepEqual(failureInfo(new Error("programming mistake")), { kind: null, source: null, retryAfterMs: undefined });
});
