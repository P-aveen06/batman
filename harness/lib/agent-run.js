import { agent, CompositeTraceSink, createOmega, createSpendBudgetedModelProvider, createSpendBudgetLedger, OmegaSpendBudgetExceededError, resolveDefaultTraceSink } from "@future-agi/omega-core";
import { jsonBytes, TOOL_BUDGET_ERROR } from "../tools/budget.js";
import { cardTraceSink } from "./card-trace.js";
import { failureKind } from "./failures.js";
import { createOpenCodeProvider, readModelConfig } from "./model.js";

export function data(label, value) {
    return `<${label}_data>\n${JSON.stringify(value).replaceAll("<", "\\u003c")}\n</${label}_data>`;
}

// Omega's trace hook replaces its default sink (OMEGA_TRACE_FILE), so the observer and every file sink are
// passed together. The composite also keeps a failed trace write from failing the agent: Omega awaits
// trace writes without a catch. Outside a card's run there is no per-card file, and the observer is alone.
export function agentTrace(observeTrace) {
    const sinks = [observeTrace];
    if (process.env.OMEGA_TRACE_FILE) sinks.push(resolveDefaultTraceSink());
    const card = cardTraceSink();
    if (card) sinks.push(card);
    return sinks.length === 1 ? observeTrace : new CompositeTraceSink(sinks);
}

// The most one model reply may be, thinking included. Without it Omega caps every reply of a model it does not know
// at 1,024 tokens, which cuts a longer plan in half. The longest real plan had about 2,000 tokens, and a model that repeats
// itself runs until this limit. Omega lowers it by itself when fewer tokens are left in the run.
export const MAX_REPLY_TOKENS = 8_192;

// The Planner and the Builder think at high effort, and thinking counts as part of the reply.
export const HIGH_EFFORT = Object.freeze({ reasoningEffort: "high", maxReplyTokens: 32_768 });

export function tokenBudget(maxRunTokens, maxReplyTokens = MAX_REPLY_TOKENS) {
    return { maxRunTokens, reserveOutputTokens: maxReplyTokens, mode: "block" };
}

export const cacheHitRatio = (usage) => usage?.inputTokens ? (usage.cacheReadInputTokens ?? 0) / usage.inputTokens : null;

export function telemetry(onEvent, limits, { agent: id, version }) {
    const emit = (type, fields, ...evidence) => onEvent(
        { type, agent: id, [`${id}Version`]: version, at: new Date().toISOString(), ...fields },
        ...evidence,
    );
    const traceEvents = [];
    const starts = new Map();
    const toolResults = [];
    const hit = new Set();
    let turns = 0;
    let usage;
    function limit(event) {
        if (!hit.has(event.limit)) {
            hit.add(event.limit);
            emit("limit_hit", event);
        }
    }
    return {
        limit,
        selfCheck: (event) => emit("self_check", event),
        checkRejected: (event) => emit("check_rejected", event),
        trace: { record(event) {
            traceEvents.push(event);
            if (event.kind === "model.requested") {
                starts.set(`${event.runId}:${event.data.turn}`, {
                    time: performance.now(), model: event.data.requestModel,
                });
            } else if (event.kind === "tool.finished" && event.data.runtimeToolCallBudgetDenied) {
                limit({ limit: "tool_calls", max: limits.maxToolCalls });
            } else if (event.kind === "run.model_call_limit") {
                limit({ limit: "turns", max: limits.maxTurns });
            }
        } },
        onModelResponse(response, context) {
            turns++;
            const counts = response.usage ?? {};
            for (const [key, count] of Object.entries(counts)) {
                if (typeof count === "number") {
                    usage ??= {};
                    usage[key] = (usage[key] ?? 0) + count;
                }
            }
            const started = starts.get(`${context.runId}:${context.turn}`);
            emit("model_call", {
                turn: turns,
                model: started?.model ?? context.model,
                inputTokens: counts.inputTokens ?? null,
                cacheReadInputTokens: counts.cacheReadInputTokens ?? null,
                outputTokens: counts.outputTokens ?? null,
                reasoningTokens: counts.reasoningTokens ?? null,
                durationMs: started === undefined ? 0 : performance.now() - started.time,
            });
        },
        onToolResult(result, { call }) {
            if (!result.metadata?.runtimeToolCallBudgetDenied) {
                toolResults.push(result);
            }
            const key = ["read_file", "git_diff"].includes(call.name) ? "path" : "pattern";
            emit("tool_call", {
                tool: call.name, [key]: call.arguments[key] ?? null,
                resultBytes: jsonBytes(result.content), truncated: result.content?.truncated === true,
                durationMs: result.metadata?.durationMs ?? 0,
            });
            if (result.content?.error === TOOL_BUDGET_ERROR) {
                return { action: "finalize", reason: `${id[0].toUpperCase()}${id.slice(1)} tool byte budget used` };
            }
        },
        done(run, totalUsage, repairs, reason, extra) {
            const toolStop = hit.has("tool_calls") ? "tool_call_limit" : null;
            const byteStop = hit.has("bytes") ? "tool_byte_limit" : null;
            const stopReason = reason ?? run?.stopReason ?? toolStop ?? byteStop ?? "completed";
            const totals = { usage: totalUsage ?? run?.usage ?? usage ?? null, turns, toolCalls: toolResults.length, stopReason, repairs };
            // Raw evidence is the optional second callback argument, not JSONL event data.
            emit(`${id}_done`, { ...totals, cacheHitRatio: cacheHitRatio(totals.usage), ...extra }, {
                traceEvents, output: { content: "", ...run, toolResults },
            });
            return totals;
        },
        get turns() { return turns; },
    };
}

export function sharedToolBudget(max) {
    let remaining = max;
    return { claim(requested) {
        const admitted = Math.min(remaining, requested);
        remaining -= admitted;
        return { admitted, remaining };
    } };
}

export function failureReason(error, observe, limits) {
    if (error instanceof OmegaSpendBudgetExceededError) {
        if (error.dimension !== "tokens") {
            return "provider_budget_unsupported";
        }
        observe.limit({ limit: "tokens", max: error.limit, projected: error.projected });
        return "token_limit";
    }
    if (error.code === "OMEGA_MODEL_CALL_LIMIT" || error.run?.stopReason === "model_call_limit" ||
        (error.run !== undefined && observe.turns === limits.maxTurns)) {
        observe.limit({ limit: "turns", max: limits.maxTurns });
        return "turn_limit";
    }
    return error.run ? "invalid_output" : "error";
}

export function reportLimits(maxRunTokens, overrides, toolCalls = 0) {
    const defaults = { maxTurns: 3, maxToolCalls: toolCalls, maxToolBytes: 24 * 1024, maxRunTokens, maxReplyTokens: MAX_REPLY_TOKENS, maxRepairs: 1 };
    const limits = { ...defaults, reasoningEffort: "low", temperature: 0, ...overrides };
    for (const key of Object.keys(defaults)) {
        const minimum = ["maxTurns", "maxRunTokens", "maxReplyTokens"].includes(key) ? 1 : 0;
        if (!Number.isSafeInteger(limits[key]) || limits[key] < minimum) {
            throw new RangeError(`Invalid agent limit: ${key}.`);
        }
    }
    return limits;
}

export async function runReport({ identity, instructions, input, output, tools, limits, observe, provider }) {
    try {
        provider ??= createOpenCodeProvider(readModelConfig());
        const spendBudget = tokenBudget(limits.maxRunTokens, limits.maxReplyTokens);
        // The provider ledger also bounds JSON repair, which can be a separate invocation.
        const bounded = createSpendBudgetedModelProvider(provider, createSpendBudgetLedger({ policy: spendBudget }));
        const spec = agent({
            ...identity, model: provider.id, instructions, tools: limits.maxToolCalls ? tools : [],
            toolConcurrency: Math.max(1, limits.maxToolCalls),
            reasoningEffort: limits.reasoningEffort,
            ...(provider.capabilities?.temperature?.value === "yes" ? { temperature: limits.temperature } : {}),
        });
        const app = createOmega({
            agents: [spec], providers: [bounded], trace: agentTrace(observe.trace), spendBudget,
            maxTurns: limits.maxTurns, maxModelCalls: limits.maxTurns, onModelCallLimit: "finish",
        });
        const result = await app.runJson(input, {
            strategy: "native", output, maxRepairs: limits.maxRepairs, strictToolAllowlist: true,
            // Omega rejects an explicit zero; use an empty allowlist and a zero shared budget instead.
            ...(limits.maxToolCalls > 0 ? { maxToolCalls: limits.maxToolCalls } : {}),
            toolCallBudget: sharedToolBudget(limits.maxToolCalls),
            onModelResponse: observe.onModelResponse, onToolResult: observe.onToolResult,
        });
        if (["turn_limit", "model_call_limit"].includes(result.run?.stopReason)) {
            observe.limit({ limit: "turns", max: limits.maxTurns });
        }
        return result;
    } catch (error) {
        const failure = error ?? {};
        const reason = failureReason(failure, observe, limits);
        // A provider outage or usage limit says nothing about the answer: log the tokens, then let the step decide.
        if (failureKind(error) !== null) {
            observe.done(failure.run, failure.usage, failure.repairs ?? 0, reason);
            throw error;
        }
        return { run: failure.run, usage: failure.usage, repairs: failure.repairs ?? 0, reason };
    }
}

export function reportOutput(schema, validate) {
    return { schema, standardSchema: { "~standard": {
        version: 1, vendor: "nightshift",
        validate(value) {
            const issues = validate(value);
            return issues.length ? { issues } : { value };
        },
    } } };
}
