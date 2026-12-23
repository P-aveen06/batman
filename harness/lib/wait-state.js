import { failureDetail } from "./failures.js";
import { isModelProvider, modelProvider } from "./model.js";

// Waits for a usage limit or an outage: how long each lasts, how a streak counts, and the gate that holds the claims.
export const OUTAGE_CAP = 5;
const STATUS_EVERY_MS = 60_000;
const MINUTE_MS = 60_000;
const USAGE_RECHECK_MS = 60 * MINUTE_MS;
const LIMIT_MINUTES = Object.freeze([15, 30, 60]);
const OUTAGE_MINUTES = Object.freeze([1, 2, 5, 10, 15]);

const groupOf = (code) => (code === "usage_limit" ? "limit" : "outage");
const iso = (ms) => new Date(ms).toISOString();
// A streak counts its waits from 1, and the last minutes of a schedule repeat.
const scheduleMs = (minutes, count) => minutes[Math.min(count, minutes.length) - 1] * MINUTE_MS;
const usageAddressWait = (wait) => wait.code === "usage_limit" && wait.source === "opencode";
// A wait for the service that answered the agents before MODEL_PROVIDER was changed. It could hold the new one for days, and
// its streak says nothing about the new one.
const providerChanged = ({ source }) => isModelProvider(source) && source !== modelProvider();
const waitingStatus = (wait) => ({ state: "waiting", code: wait.code, resume_at: wait.resumeAt, since: wait.since });

export const waitBody = ({ code, resumeAt }) => ({ code, resume_at: resumeAt });

// The OpenCode usage address decides when its limit ends. Null means the schedule applies.
async function usageResume(kind, source, usage) {
    if (kind !== "limit" || source !== "opencode") return null;
    const answer = await usage();
    return answer?.limited ? answer.resumeAt : null;
}

// The wait for a failed run, or null when the card must fail instead. Outages that outlast OUTAGE_CAP waits of one card,
// while every service answers, are the card's own fault, and must not hold the harness for ever.
export async function planWait({ error, previous, card, now, healthy, usage }) {
    const { kind, code, source, retryAfterMs } = failureDetail(error);
    const group = groupOf(code);
    const streak = Boolean(previous) && !providerChanged(previous) && groupOf(previous.code) === group;
    if (group === "outage" && healthy && streak && previous.card === card && previous.count >= OUTAGE_CAP) return null;
    const count = streak ? previous.count + 1 : 1;
    const resumed = await usageResume(kind, source, usage);
    const schedule = kind === "limit" ? LIMIT_MINUTES : OUTAGE_MINUTES;
    // A server that asked for a longer pause is not retried sooner.
    const floor = Number.isFinite(retryAfterMs) ? now + retryAfterMs : now;
    const resumeAt = Math.max(resumed ?? now + scheduleMs(schedule, count), floor);
    return { code, source, since: iso(now), resumeAt: iso(resumeAt), count, card, active: true };
}

// The harness's waits. One wait is saved in state/wait.json, so a restart keeps it, and no card is claimed while it holds.
export function createWaits({ state, board, status, log, clock, usage, healthy }) {
    let lastStatusAt = 0;
    let nextUsageAt;

    // Why the wait is over, if it is: its time has come, the agents use another service now, or the usage address shows no
    // limited meter.
    async function endReason(wait, now) {
        // A resume time that cannot be read ends the wait at once, rather than holding the harness for ever.
        const resumeAt = Date.parse(wait.resumeAt);
        if (Number.isNaN(resumeAt) || now >= resumeAt) return "time";
        if (providerChanged(wait)) return "provider_changed";
        if (!usageAddressWait(wait) || (nextUsageAt !== undefined && now < nextUsageAt)) return null;
        nextUsageAt = now + USAGE_RECHECK_MS;
        const answer = await usage();
        return answer?.limited === false ? "limit_reset" : null;
    }

    async function end(wait, reason, now) {
        state.writeWait({ ...wait, active: false });
        log.info("wait_ended", { details: { code: wait.code, waited_ms: now - Date.parse(wait.since), reason } });
        await status.report({ state: "running" });
    }

    return {
        plan: (error, card) => planWait({ error, previous: state.readWait(), card, now: clock.now(), healthy: healthy(), usage }),

        // Saved before the result is posted and the claim is over. A replay after a crash starts the same wait again.
        async begin(wait, fields, message) {
            const now = clock.now();
            state.writeWait(wait);
            lastStatusAt = now;
            nextUsageAt = now + USAGE_RECHECK_MS;
            log.warn("wait_started", {
                ...fields, details: { code: wait.code, source: wait.source, resume_at: wait.resumeAt, count: wait.count, message },
            });
            await status.report(waitingStatus(wait));
        },

        // A job that ended with another outcome than waiting ends its streak, so the next failure starts at the first wait.
        settle() {
            state.clearWait();
        },

        // The first word to the board after a start. A wait saved before the restart still holds, and its end is not moved.
        async announce(since) {
            const wait = state.readWait();
            if (!wait?.active) return status.report({ state: "running", since });
            lastStatusAt = clock.now();
            return status.report(waitingStatus(wait));
        },

        // True while the harness must not claim. Repeats the waiting status, and ends the wait when its time has come.
        async holds() {
            const wait = state.readWait();
            if (!wait?.active) return false;
            const now = clock.now();
            const reason = await endReason(wait, now);
            if (reason) {
                await end(wait, reason, now);
                return false;
            }
            if (now - lastStatusAt >= STATUS_EVERY_MS) {
                lastStatusAt = now;
                await status.report(waitingStatus(wait));
            }
            return true;
        },

        // A lost contact is reported once the board answers again, and then the current state is shown.
        async refresh() {
            const lost = board.lostContact();
            if (!lost) return;
            await status.report({ state: "waiting", code: "network", since: lost.since });
            const wait = state.readWait();
            if (!wait?.active) return status.report({ state: "running" });
            lastStatusAt = clock.now();
            return status.report(waitingStatus(wait));
        },
    };
}
