import assert from "node:assert/strict";
import { test } from "node:test";
import { tirionFailure } from "../lib/tirion.js";

const FAILED = { code: 1 };
const LIMIT = { kind: "limit", code: "usage_limit" };
const NETWORK = { kind: "outage", code: "network" };
const SERVICE_DOWN = { kind: "outage", code: "service_down" };
const incomplete = (fields = {}) => ({ exit_classification: "incomplete", ...fields });
// The real result of a run that the recovery could not finish: an ordinary incomplete run, with no error.
const exhausted = incomplete({
    outcome: { status: "incomplete", reason: "recovery_exhausted" },
    incomplete: { reason: "recovery_exhausted", had_tool_successes: true },
    stop_reason: "end_turn",
    error: null,
});
const STEP = "03-run-tirion";
// Tirion's real provider_retry events. One blip gives a retrying, a recovered and a summary event, in that order.
const retrying = (data = {}) => ({
    type: "provider_retry",
    data: { step: STEP, origin: "main", phase: "attempt", outcome: "retrying", attempt: 1, reason: "idle_timeout", delay_ms: 182, stalled_ms: 71619, ...data },
});
const recovered = { type: "provider_retry", data: { step: STEP, origin: "main", phase: "attempt", outcome: "recovered", attempt: 1, reason: "idle_timeout" } };
const summary = {
    type: "provider_retry",
    data: {
        step: STEP, origin: "main", phase: "summary", outcome: "completed", last_reason: "idle_timeout", retry_notices: 1,
        recovery: { service: "provider", state: "recovered", cause: { category: "transport" }, last_failure: { category: "transport" }, last_action: "retry_stream", attempts: 1, next_action: "none" },
    },
};
const blip = [retrying(), recovered, summary];
// A retry that never settled, as the stream ends in the middle of it.
const openTransport = retrying({ recovery: { state: "retrying", last_failure: { category: "transport" } } });
const dnsStderr = "error sending request for url (https://provider.example.test/v1): dns error: failed to lookup address information\n";

test("a run that succeeded, or was aborted, has no failure", () => {
    assert.equal(tirionFailure({ exit: { code: 0 }, result: { exit_classification: "success" } }), null);
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete({ stop_reason: "usage_limit" }), aborted: true }), null);
});

test("a usage limit in an error field is a limit, whichever field names it", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ stop_reason: "usage_limit" }) }), LIMIT);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ outcome: { reason: "rate limit exceeded" } }) }), LIMIT);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ error: { message: "Too many requests" } }) }), LIMIT);
    assert.deepEqual(tirionFailure({ exit: FAILED, stderr: "provider answered HTTP 429\n" }), LIMIT);
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), events: [{ type: "error", data: { message: "quota exceeded" } }] }), LIMIT);
});

test("the final text, the prompts and the tool output never count", () => {
    const result = incomplete({ final_text: "I reached the usage limit and stopped." });
    const events = [{ type: "tool_call_completed", data: { output: "rate limit", reason: "usage limit" } }];
    assert.equal(tirionFailure({ exit: FAILED, result, events }), null);
});

test("an idle stream that ran out of retries, or a transport failure, is a network outage", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), events: [openTransport] }), NETWORK);
    const timeout = { type: "provider_retry", data: { recovery: { last_failure: { category: "timeout" } } } };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ error: { category: "network" } }), events: [timeout] }), NETWORK);
});

test("an overloaded provider whose recovery ran out is an outage that answered: service_down", () => {
    const overloaded = { type: "provider_retry", data: { outcome: "retrying", recovery: { last_failure: { category: "overloaded" } } } };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: exhausted, events: [overloaded] }), SERVICE_DOWN);
});

test("an idle timeout that Tirion got past, and a run with no error field, are not failures", () => {
    const settled = retrying({ recovery: { state: "recovered", last_failure: { category: "transport" } } });
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [settled] }), null);
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [recovered] }), null);
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete() }), null);
});

test("a blip that Tirion got past does not make a later, unrelated incomplete run an outage", () => {
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete({ incomplete: { reason: "max_turns" } }), events: blip }), null);
});

test("a recovery that ran out after a transport failure is a network outage", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, result: exhausted, events: [openTransport] }), NETWORK);
});

test("a run that wrote no result, after a transport failure, is a network outage", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, events: [openTransport] }), NETWORK);
});

test("an early limit that a later try got past, then an unrelated failure, is neither a limit nor an outage", () => {
    const earlyLimit = retrying({ message: "429 usage limit reached" });
    const unrelated = { type: "error", data: { reason: "tool_error", message: "The patch did not apply" } };
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [earlyLimit, recovered, unrelated] }), null);
});

test("an early open limit retry, then a recovery, then an unrelated incomplete run, is not a failure", () => {
    const earlyLimit = retrying({ message: "429 usage limit reached" });
    const unrelated = incomplete({ incomplete: { reason: "max_turns" } });
    assert.equal(tirionFailure({ exit: FAILED, result: unrelated, events: [earlyLimit, recovered] }), null);
});

test("an aborted run has no failure, even when its recovery ran out after a transport failure", () => {
    assert.equal(tirionFailure({ exit: FAILED, result: exhausted, events: [openTransport], aborted: true }), null);
});

test("a closing error after a transport retry that ran out is a network outage", () => {
    const closing = { type: "error", data: { message: "Tirion stopped after its retries" } };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: exhausted, events: [openTransport, closing] }), NETWORK);
});

test("a failed tool call never counts, even when its message names a limit or it carries a transport failure", () => {
    const toolLimit = { type: "tool_call_failed", data: { message: "rate limit exceeded" } };
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [toolLimit] }), null);
    const toolOutage = { type: "tool_error", data: { recovery: { last_failure: { category: "transport" } } } };
    assert.equal(tirionFailure({ exit: FAILED, result: exhausted, events: [toolOutage] }), null);
});

test("a settled blip, then recovery_exhausted, is an ordinary incomplete run and not an outage", () => {
    assert.equal(tirionFailure({ exit: FAILED, result: exhausted, events: blip }), null);
});

test("recovery_exhausted alone is an ordinary incomplete run", () => {
    assert.equal(tirionFailure({ exit: FAILED, result: exhausted }), null);
});

test("an open retry at the end, with no result, is a network outage", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, events: [recovered, retrying()] }), NETWORK);
});

test("an open retry with category overloaded is service_down", () => {
    const overloaded = retrying({ recovery: { state: "retrying", last_failure: { category: "overloaded" } } });
    assert.deepEqual(tirionFailure({ exit: FAILED, events: [overloaded] }), SERVICE_DOWN);
});

test("stderr that names a failed connection is a network outage when the run wrote no result", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, stderr: dnsStderr }), NETWORK);
});

test("stderr is not read when the run wrote an incomplete result", () => {
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), stderr: dnsStderr }), null);
});

test("an error that says the provider answered with a failure is service_down", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, stderr: "upstream: 502 Bad Gateway\n" }), SERVICE_DOWN);
    const overloaded = { type: "error", data: { message: "The model is overloaded" } };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), events: [overloaded] }), SERVICE_DOWN);
});

test("a usage limit in the result's error is a limit", () => {
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete({ error: { message: "usage limit reached" } }) }), LIMIT);
});

test("a usage limit in a closing error event is a limit", () => {
    const closing = { type: "error", data: { message: "usage limit reached for this account" } };
    assert.deepEqual(tirionFailure({ exit: FAILED, events: [closing] }), LIMIT);
});

test("a notice or a warning never counts, whatever its text, even when its name also says retry or error", () => {
    const notices = [
        { type: "notice", data: { message: "rate limit approaching" } },
        { type: "warning", data: { message: "quota exceeded" } },
        { type: "provider_retry_notice", data: { outcome: "retrying", reason: "idle_timeout", message: "rate limit approaching" } },
        { type: "error_warning", data: { message: "usage limit reached" } },
    ];
    for (const event of notices) {
        assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [event] }), null, event.type);
    }
});

test("tool, job, subagent, permission, approval and assistant events never count, whatever their text", () => {
    for (const type of ["tool_call_failed", "job_error", "subagent_error", "permission_error", "approval_error", "assistant_error"]) {
        const events = [{ type, data: { message: "rate limit exceeded, connection reset" } }];
        assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events }), null, type);
    }
});

test("a body that is a string or null is not read, and does not throw", () => {
    const dns = { type: "error", data: "dns error: failed to lookup" };
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events: [dns] }), null);
    const events = [{ type: "error", data: null }, { type: "provider_retry", data: "retrying" }];
    assert.equal(tirionFailure({ exit: FAILED, result: incomplete(), events }), null);
});

test("a session file's kind and payload are read like a stream's type and data", () => {
    const sessionRetry = { kind: "provider_retry", payload: { outcome: "retrying", reason: "idle_timeout" } };
    assert.deepEqual(tirionFailure({ exit: FAILED, result: incomplete(), events: [sessionRetry] }), NETWORK);
});
