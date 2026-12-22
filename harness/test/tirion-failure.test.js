import assert from "node:assert/strict";
import { test } from "node:test";
import { tirionFailure } from "../lib/tirion.js";

const FAILED = { code: 1 };
const incomplete = (fields = {}) => ({ exit_classification: "incomplete", ...fields });
const idleRetry = (recovery) => ({ kind: "provider_retry", payload: { reason: "idle_timeout", recovery } });

test("a run that succeeded, or was aborted, has no failure", () => {
    assert.equal(tirionFailure({ exit: { code: 0 }, result: { exit_classification: "success" } }), null);
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete({ stop_reason: "usage_limit" }), aborted: true }), null);
});

test("a usage limit in an error field is a limit, whichever field names it", () => {
    const limit = { kind: "limit", code: "usage_limit" };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ stop_reason: "usage_limit" }) }), limit);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ outcome: { reason: "rate limit exceeded" } }) }), limit);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ error: { message: "Too many requests" } }) }), limit);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), stderr: "provider answered HTTP 429\n" }), limit);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), events: [{ kind: "error", message: "quota exceeded" }] }), limit);
});

test("the final text, the prompts and the tool output never count", () => {
    const result = incomplete({ final_text: "I reached the usage limit and stopped." });
    const events = [{ kind: "tool_call", payload: { output: "rate limit", reason: "usage limit" } }];
    assert.equal(tirionFailure({ exit: FAILED, result, events }), null);
});

test("an idle stream that ran out of retries, or a transport failure, is a network outage", () => {
    const outage = { kind: "outage", code: "network" };
    const exhausted = idleRetry({ exhausted: true, last_failure: { category: "transport" } });
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), events: [exhausted] }), outage);
    const timeout = { kind: "provider_retry", payload: { recovery: { last_failure: { category: "timeout" } } } };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ error: { category: "network" } }), events: [timeout] }), outage);
});

test("an overloaded provider whose recovery ran out is an outage that answered: service_down", () => {
    const overloaded = { kind: "provider_retry", payload: { recovery: { last_failure: { category: "overloaded" } } } };
    const exhausted = incomplete({ incomplete: { reason: "recovery_exhausted" } });
    assert.deepEqual(tirionFailure({ exit: FAILED, result: exhausted, events: [overloaded] }), { kind: "outage", code: "service_down" });
});

test("an idle timeout that was not exhausted, and a run with no error field, are not failures", () => {
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [idleRetry({ exhausted: false })] }), null);
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete() }), null);
});

test("a blip that Tirion got past does not make a later, unrelated incomplete run an outage", () => {
    const blip = idleRetry({ state: "recovered", last_failure: { category: "transport" } });
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete({ incomplete: { reason: "max_turns" } }), events: [blip] }), null);
});

test("a recovery that ran out after a transport failure is a network outage", () => {
    const retrying = idleRetry({ state: "retrying", last_failure: { category: "transport" } });
    const exhausted = incomplete({ incomplete: { reason: "recovery_exhausted" } });
    assert.deepEqual(tirionFailure({ exit: FAILED, result: exhausted, events: [retrying] }), { kind: "outage", code: "network" });
});

test("a run that wrote no result, after a transport failure, is a network outage", () => {
    const retrying = idleRetry({ state: "retrying", last_failure: { category: "transport" } });
    assert.deepEqual(tirionFailure({ exit: FAILED, events: [retrying] }), { kind: "outage", code: "network" });
});

test("an early limit that a later try got past, then an unrelated failure, is neither a limit nor an outage", () => {
    const earlyLimit = { kind: "provider_retry", payload: { reason: "idle_timeout", message: "429 usage limit reached" } };
    const retried = idleRetry({ state: "recovered" });
    const unrelated = { kind: "error", payload: { reason: "tool_error", message: "The patch did not apply" } };
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [earlyLimit, retried, unrelated] }), null);
});

test("an aborted run has no failure, even when its recovery ran out after a transport failure", () => {
    const retrying = idleRetry({ state: "retrying", last_failure: { category: "transport" } });
    const exhausted = incomplete({ incomplete: { reason: "recovery_exhausted" } });
    assert.equal(tirionFailure({ exit: FAILED, result: exhausted, events: [retrying], aborted: true }), null);
});
