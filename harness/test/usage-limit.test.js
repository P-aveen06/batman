import assert from "node:assert/strict";
import { test } from "node:test";
import { createUsageCheck, readUsage } from "../lib/usage-limit.js";

const NOW = Date.parse("2026-12-22T10:00:00.000Z");
const RESET = "2026-12-23T00:00:00.000Z";
const RESUME_AT = Date.parse(RESET) + 30_000;
const ok = { status: "ok", percent: 12, resetsAt: RESET };
const limited = (resetsAt = RESET) => ({ status: "rate-limited", percent: 100, resetsAt });
const answer = (meters = {}) => ({ usage: { rolling: ok, weekly: ok, monthly: ok, ...meters } });
const clock = { now: () => NOW };
// Timers that never fire, so no test waits for the 15 second timeout.
const idleTimers = { setTimeout: () => 1, clearTimeout() {} };

test("a limited weekly meter resumes 30 seconds after its reset, while the other meters are ok", () => {
    assert.deepEqual(readUsage(answer({ weekly: limited() }), NOW), { limited: true, resumeAt: RESUME_AT });
});

test("with two limited meters, the latest reset decides", () => {
    const earlier = limited("2026-12-22T12:00:00.000Z");
    assert.deepEqual(readUsage(answer({ rolling: earlier, weekly: limited() }), NOW), { limited: true, resumeAt: RESUME_AT });
});

test("when no meter is limited, the limit is over", () => {
    assert.deepEqual(readUsage(answer(), NOW), { limited: false });
});

test("a reset in the past, a reset that is not a date, and a missing reset are not used", () => {
    assert.equal(readUsage(answer({ weekly: limited("2026-12-22T09:00:00.000Z") }), NOW), null);
    assert.equal(readUsage(answer({ weekly: limited("soon") }), NOW), null);
    assert.equal(readUsage(answer({ weekly: { status: "rate-limited" } }), NOW), null);
});

test("an answer of another shape, a missing meter or an unknown status is not used", () => {
    assert.equal(readUsage(null, NOW), null);
    assert.equal(readUsage({ usage: "weekly" }, NOW), null);
    assert.equal(readUsage({ usage: { rolling: ok, weekly: ok } }, NOW), null);
    assert.equal(readUsage(answer({ weekly: { status: "unknown" } }), NOW), null);
});

test("the usage address is asked with the key, and a redirect is refused", async () => {
    const calls = [];
    const fetch = async (url, options) => {
        calls.push({ url, options });
        return new Response(JSON.stringify(answer({ weekly: limited() })), { status: 200 });
    };
    const check = createUsageCheck({ apiKey: "fake-key-for-testing", fetch, clock, timers: idleTimers });
    assert.deepEqual(await check(), { limited: true, resumeAt: RESUME_AT });
    assert.equal(calls[0].url, "https://opencode.ai/inference/go/v1/usage");
    assert.equal(calls[0].options.headers.Authorization, "Bearer fake-key-for-testing");
    assert.equal(calls[0].options.redirect, "error");
});

test("an answer that cannot be used gives null: a refused status, a body that is not JSON, a network failure or a past reset", async () => {
    const check = (fetch) => createUsageCheck({ apiKey: "fake-key-for-testing", fetch, clock, timers: idleTimers })();
    const reply = (body, status = 200) => async () => new Response(body, { status });
    assert.equal(await check(reply(JSON.stringify(answer({ weekly: limited() })), 403)), null);
    assert.equal(await check(reply("<html>busy</html>")), null);
    assert.equal(await check(async () => { throw new TypeError("fetch failed"); }), null);
    assert.equal(await check(reply(JSON.stringify(answer({ weekly: limited("2026-12-22T09:00:00.000Z") })))), null);
});

test("a request that is not answered within 15 seconds gives null", async () => {
    const timeouts = [];
    const timers = { setTimeout(fn, ms) { timeouts.push(ms); fn(); return 1; }, clearTimeout() {} };
    const hangs = (_url, { signal }) => new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    assert.equal(await createUsageCheck({ apiKey: "fake-key-for-testing", fetch: hangs, clock, timers })(), null);
    assert.deepEqual(timeouts, [15_000]);
});

test("another service's key is never sent to the OpenCode usage address", async () => {
    let asked = false;
    const fetch = async () => { asked = true; return new Response("{}"); };
    assert.equal(await createUsageCheck({ provider: "openai", apiKey: "fake-key-for-testing", fetch, clock, timers: idleTimers })(), null);
    assert.equal(asked, false);
});

test("without a key nothing is asked", async () => {
    let asked = false;
    const fetch = async () => {
        asked = true;
        return new Response("{}");
    };
    assert.equal(await createUsageCheck({ apiKey: "", fetch, clock, timers: idleTimers })(), null);
    assert.equal(asked, false);
});
