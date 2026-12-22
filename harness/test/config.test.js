import assert from "node:assert/strict";
import test from "node:test";
import { readHarnessConfig } from "../lib/config.js";

const env = { BOARD_URL: "http://127.0.0.1:1", HARNESS_TOKEN: "fixture-secret" };

test("build agents get double the shared limits, and both follow env overrides", () => {
    const config = readHarnessConfig(env);
    assert.deepEqual(config.limits, { maxRunTokens: 60_000, maxTurns: 6, maxToolCalls: 10 });
    assert.deepEqual(config.buildLimits, { maxRunTokens: 120_000, maxTurns: 12, maxToolCalls: 20 });
    assert.ok(Object.isFrozen(config.buildLimits));
    const overridden = readHarnessConfig({ ...env, HARNESS_MAX_RUN_TOKENS: "5000", HARNESS_MAX_TURNS: "4", HARNESS_MAX_TOOL_CALLS: "0" });
    assert.deepEqual(overridden.limits, { maxRunTokens: 5000, maxTurns: 4, maxToolCalls: 0 });
    assert.deepEqual(overridden.buildLimits, { maxRunTokens: 10_000, maxTurns: 8, maxToolCalls: 0 });
});

test("planner gets twice the build token budget, with the build turns and tool calls, and follows env overrides", () => {
    const config = readHarnessConfig(env);
    assert.deepEqual(config.plannerLimits, { maxRunTokens: 240_000, maxTurns: 12, maxToolCalls: 20 });
    assert.ok(Object.isFrozen(config.plannerLimits));
    const overridden = readHarnessConfig({ ...env, HARNESS_MAX_RUN_TOKENS: "5000", HARNESS_MAX_TURNS: "4", HARNESS_MAX_TOOL_CALLS: "0" });
    assert.deepEqual(overridden.plannerLimits, { maxRunTokens: 20_000, maxTurns: 8, maxToolCalls: 0 });
});
