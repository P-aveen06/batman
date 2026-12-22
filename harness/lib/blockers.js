import { OmegaSpendBudgetExceededError } from "@future-agi/omega-core";
import { safeText } from "./config.js";
import { IntegrationConflictError } from "./git.js";
import { CommandTimeoutError } from "./run-shell.js";
import { TirionFailedError } from "./tirion.js";

// Why a card stopped, as the board shows it. "retry_limit" is the board's own: the harness never sends it.
export const BLOCKER_CODES = new Set([
    "question", "retry_limit", "token_limit", "merge_conflict", "ci_setup", "sonar_timeout", "security_review",
    "too_many_findings", "unsure_check", "nothing_to_change", "credentials", "builder_failed", "repo_setup", "timed_out", "other",
]);
const DETAIL_LIMIT = 1_000;

// A step throws this when it knows why the card stopped. The code and the step reach the board as the blocker.
export class BlockedError extends Error {
    constructor(code, message, step, links) {
        super(message);
        this.name = "BlockedError";
        this.code = code;
        this.step = step;
        this.links = links;
    }
}

export function isTokenLimit(error) {
    return error instanceof OmegaSpendBudgetExceededError && error.dimension === "tokens";
}

// The blocker that a failed step's error implies. An error that implies none gives undefined, and cleanBlocker fills it in.
// A blocker that the error already carries wins: a replacement error keeps what the original one implied.
export function blockerFor(error) {
    if (error?.blocker) return error.blocker;
    if (error instanceof BlockedError) return { code: error.code, step: error.step, links: error.links };
    if (error instanceof TirionFailedError) return { code: "builder_failed", step: error.step };
    if (error instanceof IntegrationConflictError) return { code: "merge_conflict" };
    if (error instanceof CommandTimeoutError) return { code: "timed_out" };
    if (isTokenLimit(error)) return { code: "token_limit" };
    if (error?.status === 401 || error?.status === 403) return { code: "credentials" };
    return undefined;
}

export const pullLinks = (url) => (url ? [{ label: "Pull request", url }] : []);

// The blocker as the board gets it: a known code, the detail scrubbed and cut to 1,000 characters, and only web links.
// A failed card without a blocker is "other", and its remarks are the detail.
export function cleanBlocker(blocker, remarks, secrets) {
    const clean = (text) => safeText(String(text), secrets);
    const detail = Array.from(clean(blocker?.detail ?? remarks ?? "")).slice(0, DETAIL_LIMIT).join("");
    const links = (blocker?.links ?? [])
        .filter(({ url }) => /^https?:\/\//u.test(url ?? ""))
        .map(({ label, url }) => ({ label: clean(label ?? ""), url: clean(url) }));
    return {
        code: BLOCKER_CODES.has(blocker?.code) ? blocker.code : "other",
        detail,
        ...(blocker?.step ? { step: clean(blocker.step) } : {}),
        ...(links.length ? { links } : {}),
    };
}
