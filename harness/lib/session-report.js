import { gitIn } from "./git.js";
import { tirionSessionTokens } from "./tirion.js";

// The board shows at most this much of a session's summary.
const SUMMARY_LIMIT = 2_000;
// A usage limit or a provider outage interrupts a session: its work can be done again, so it is not a failure.
const INTERRUPTING_FAILURES = new Set(["limit", "outage"]);

// Session reports are best effort: a failed post is logged once, and never fails the step, the card or the loop.
async function post(run, body) {
    try {
        await run.board.session(run.card, run.leaseEpoch, body);
    } catch (error) {
        run.log.warn("recovery", { details: { reason: "session_report_failed", error: run.errorText(error) } });
    }
}

const definedOnly = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null));

// A count that Tirion did not report is left out, never sent as 0.
function tokensOf(session) {
    const { in: input, out: output, cached, reasoning } = tirionSessionTokens(session);
    return definedOnly({ input, output, cached, reasoning });
}

// Tirion reports its cost in micro-dollars.
function usdOf(session) {
    const micros = session?.estimated_usd_micros;
    return Number.isFinite(micros) ? micros / 1_000_000 : undefined;
}

function resultOf({ ok, exitClassification, aborted, failureKind }) {
    if (aborted || INTERRUPTING_FAILURES.has(failureKind)) return "interrupted";
    if (ok) return "completed";
    return exitClassification === "timed_out" ? "timed_out" : "failed";
}

function endFields({ tirion, failure, filesChanged, aborted }) {
    const session = tirion?.usage?.session;
    const tokens = tokensOf(session);
    return definedOnly({
        ended_at: tirion?.endedAt ?? new Date().toISOString(),
        result: resultOf({ ok: tirion?.ok, exitClassification: tirion?.exitClassification, aborted, failureKind: failure?.failureKind }),
        tokens: Object.keys(tokens).length ? tokens : undefined,
        estimated_usd: usdOf(session),
        actions: tirion?.actions,
        files_changed: filesChanged,
    });
}

// The start is posted before Tirion runs, so the board shows the session while it runs. Its fields repeat in every later post.
export async function startSession(run, { alias, purpose, model }) {
    const base = { session_id: alias, attempt: run.attempt, purpose, model, started_at: new Date().toISOString() };
    await post(run, base);
    return base;
}

// Ends a session once its outcome is known: after the step's commit when it completed, otherwise as its run ended.
export function endSession(run, base, { tirion, failure, filesChanged, aborted }) {
    return post(run, { ...base, ...endFields({ tirion, failure, filesChanged, aborted }) });
}

// The number of files in a step's commit. A commit that cannot be read leaves the count out.
export async function countFiles(workspace, sha) {
    try {
        const names = await gitIn(workspace, ["show", "--name-only", "--format=", sha]);
        return names.split("\n").filter(Boolean).length;
    } catch {
        return undefined;
    }
}

// Sent once the build's secret scan has passed. A skipped fix pass has no session, so it has nothing to send.
export async function sendSummaries(run, steps) {
    for (const { session, finalText } of steps.filter((step) => step?.session)) {
        const summary = Array.from(run.clean(finalText ?? "")).slice(0, SUMMARY_LIMIT).join("");
        if (summary) await post(run, { ...session, summary });
    }
}
