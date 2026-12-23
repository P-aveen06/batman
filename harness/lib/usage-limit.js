const USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const METERS = Object.freeze(["rolling", "weekly", "monthly"]);
const TIMEOUT_MS = 15_000;
// A meter resets a little after its stated time; the margin keeps the retry from landing just before the reset.
const RESET_MARGIN_MS = 30_000;

const isMeter = (meter) => meter !== null && typeof meter === "object" && ["ok", "rate-limited"].includes(meter.status);
const resetTime = (meter) => (typeof meter.resetsAt === "string" ? Date.parse(meter.resetsAt) : Number.NaN);

// The latest reset among the limited meters decides when to try again. Anything unexpected, or a reset that is not in the
// future, gives null, and the caller then uses its own schedule.
export function readUsage(body, now) {
    const meters = METERS.map((name) => body?.usage?.[name]);
    if (!meters.every(isMeter)) return null;
    const limited = meters.filter((meter) => meter.status === "rate-limited");
    if (limited.length === 0) return { limited: false };
    const latest = Math.max(...limited.map(resetTime));
    if (Number.isNaN(latest) || latest <= now) return null;
    return { limited: true, resumeAt: latest + RESET_MARGIN_MS };
}

// The parsed answer, or null: a timeout, a refused redirect, a failed status, or a body that is not JSON.
async function fetchUsage({ apiKey, fetch, timers, timeoutMs }) {
    const controller = new AbortController();
    const timer = timers.setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(USAGE_URL, {
            headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error", signal: controller.signal,
        });
        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            return null;
        }
        return await response.json();
    } catch {
        return null;
    } finally {
        timers.clearTimeout(timer);
    }
}

// Asks the OpenCode usage address. The result is { limited: false }, { limited: true, resumeAt } (epoch ms), or null when
// the answer cannot be used.
export function createUsageCheck({ provider = "opencode", apiKey, fetch = globalThis.fetch, clock = Date, timers = globalThis, timeoutMs = TIMEOUT_MS }) {
    return async function usageCheck() {
        // Without a key the address refuses, and another service's key must never be sent there. The caller's own schedule applies.
        if (provider !== "opencode" || !apiKey) return null;
        const body = await fetchUsage({ apiKey, fetch, timers, timeoutMs });
        return body === null ? null : readUsage(body, clock.now());
    };
}
