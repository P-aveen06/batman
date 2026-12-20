export const TOOL_BUDGET_ERROR = "Tool budget used. Write your plan now with what you have.";

export const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));

export function createToolBudget(maxBytes, onLimit = () => {}) {
    let used = 0;
    let exhausted = false;
    return {
        take(result) {
            const bytes = jsonBytes(result);
            if (!exhausted && used + bytes <= maxBytes) {
                used += bytes;
                return result;
            }
            if (!exhausted) {
                exhausted = true;
                onLimit({ limit: "bytes", max: maxBytes, used, requested: bytes });
            }
            return { error: TOOL_BUDGET_ERROR };
        },
        get exhausted() {
            return exhausted || used >= maxBytes;
        },
    };
}

export function toolResult(value) {
    // JSON string escaping marks payload boundaries; these fields are repository data.
    return value;
}
