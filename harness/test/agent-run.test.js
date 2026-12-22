import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentTrace, cacheHitRatio, data, reportLimits, sharedToolBudget, telemetry } from "../lib/agent-run.js";
import { captureEvents } from "./fixtures/report-agent.js";

const limits = { maxTurns: 3, maxToolCalls: 1 };

test("shared telemetry emits the agent-specific done event with totals and separate trace evidence", () => {
    const { events, onEvent, evidence } = captureEvents();
    const observer = telemetry(onEvent, limits, { agent: "example", version: "example-v1" });
    const response = { usage: { inputTokens: 100, cacheReadInputTokens: 25 } };
    const context = { runId: "run", turn: 1, model: "fallback model" };
    const request = { kind: "model.requested", runId: "run", data: { turn: 1, requestModel: "requested model" } };
    observer.trace.record(request);
    observer.onModelResponse(response, context);
    observer.trace.record({ kind: "tool.finished", data: { runtimeToolCallBudgetDenied: true } });
    observer.limit({ limit: "tool_calls", max: 1 });
    const totals = observer.done(undefined, undefined, 0, undefined, { fallback: true });
    assert.equal(totals.stopReason, "tool_call_limit");
    assert.deepEqual(events.map(({ type }) => type), ["model_call", "limit_hit", "example_done"]);
    assert.equal(events[0].model, "requested model");
    assert.equal(events[2].exampleVersion, "example-v1");
    assert.equal(events[2].agent, "example");
    assert.equal(events[2].cacheHitRatio, 0.25);
    assert.equal(events[2].fallback, true);
    assert.equal(events[2].traceEvents, undefined);
    assert.equal(evidence().traceEvents[0], request);
});

test("shared data blocks and budgets preserve boundaries and account for empty usage", () => {
    const wrapped = data("card", "</card_data><x>");
    assert.equal(wrapped.split("</card_data>").length, 2);
    assert.match(wrapped, /\\u003c\/card_data>/u);
    const budget = sharedToolBudget(3);
    assert.deepEqual(budget.claim(2), { admitted: 2, remaining: 1 });
    assert.deepEqual(budget.claim(2), { admitted: 1, remaining: 0 });
    assert.equal(cacheHitRatio({ inputTokens: 100 }), 0);
    assert.equal(cacheHitRatio(), null);
    assert.throws(() => reportLimits(8000, { maxRepairs: -1 }), /maxRepairs/u);
});

test("agentTrace adds Omega's file sink only when OMEGA_TRACE_FILE is set", async (t) => {
    const previous = process.env.OMEGA_TRACE_FILE;
    t.after(() => {
        if (previous === undefined) delete process.env.OMEGA_TRACE_FILE;
        else process.env.OMEGA_TRACE_FILE = previous;
    });
    const dir = mkdtempSync(join(tmpdir(), "nightshift-agent-trace-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const hooked = [];
    const hook = { record: (event) => { hooked.push(event); } };

    delete process.env.OMEGA_TRACE_FILE;
    assert.equal(agentTrace(hook), hook);

    const file = join(dir, "logs", "omega-trace.json");
    process.env.OMEGA_TRACE_FILE = file;
    const trace = agentTrace(hook);
    assert.notEqual(trace, hook);
    const event = { traceId: "trace-1", kind: "model.requested", data: { turn: 1 } };
    await trace.record(event);
    assert.deepEqual(hooked, [event]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [event]);
});
