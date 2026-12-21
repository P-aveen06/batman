const TOKEN_FIELDS = ["in", "out", "cached", "reasoning"];
export const emptyTokens = () => ({ in: 0, out: 0, cached: 0, reasoning: 0 });

export function usageTokens(usage = {}) {
    const { inputTokens, outputTokens, cacheReadInputTokens, reasoningTokens } = usage ?? {};
    const counts = { in: inputTokens, out: outputTokens, cached: cacheReadInputTokens, reasoning: reasoningTokens };
    return Object.fromEntries(TOKEN_FIELDS.filter((key) => Number.isFinite(counts[key])).map((key) => [key, counts[key]]));
}

export function addTokens(total, counts) {
    for (const key of TOKEN_FIELDS) total[key] += counts[key] ?? 0;
}

export function agentEventLogger(log, { step, card, job, attempt, maxToolCalls } = {}) {
    const fields = { step, card, job, attempt };
    const total = emptyTokens();
    const limitsSeen = new Set();
    let done;

    function limitHit({ agent, limit, max }) {
        if (limitsSeen.has(limit)) return;
        limitsSeen.add(limit);
        log.warn("limit_hit", { ...fields, details: { agent, limit, max } });
    }

    function onEvent(event) {
        const { type, model, durationMs, agent, turn, tool, path, pattern, resultBytes, truncated } = event;
        if (type === "model_call") {
            const tokens = usageTokens(event);
            addTokens(total, tokens);
            log.info(type, { ...fields, model, duration_ms: durationMs, tokens, details: { agent, turn } });
        } else if (type === "tool_call") {
            log.info(type, { ...fields, duration_ms: durationMs, details: { agent, tool, path, pattern, resultBytes, truncated } });
        } else if (type === "limit_hit") {
            limitHit(event);
        } else if (type?.endsWith("_done")) {
            const { usage, turns, toolCalls, stopReason } = event;
            done = { agent, usage, turns, toolCalls, stopReason };
            checkToolLimit(done);
        }
    }

    function checkToolLimit({ agent, toolCalls }) {
        if (maxToolCalls > 0 && toolCalls >= maxToolCalls) limitHit({ agent, limit: "tool_calls", max: maxToolCalls });
    }

    onEvent.totals = (result) => ({ ...total, ...usageTokens(result?.usage ?? done?.usage) });
    onEvent.finish = (agent, result) => {
        checkToolLimit({ agent, toolCalls: result?.toolCalls });
        return {
            agent, turns: result?.turns ?? done?.turns, toolCalls: result?.toolCalls ?? done?.toolCalls,
            stopReason: result?.stopReason ?? done?.stopReason,
        };
    };
    return onEvent;
}
