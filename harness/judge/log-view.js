import { readFile } from "node:fs/promises";

const SHOWN = new Set([
    "harness_start", "recovery", "claim", "step_started", "step_succeeded", "step_failed", "step_replayed", "card_moved", "shutdown",
]);

export async function readRunLog(file) {
    const text = await readFile(file, "utf8").catch(() => "");
    return text.split("\n").flatMap((line) => {
        try {
            return [JSON.parse(line)];
        } catch {
            // An empty last line, or one that a kill cut in half.
            return [];
        }
    });
}

export function logLine({ ts, event, job, step, details }) {
    const attempt = details?.stepAttempt > 1 ? `(stepAttempt ${details.stepAttempt})` : "";
    const place = step ? `${job} / ${step}` : job;
    return [ts.slice(11, 19), event.padEnd(14), place, details?.outcome, details?.reason, attempt].filter(Boolean).join("  ");
}

export const recentLines = (entries, count) => entries.filter(({ event }) => SHOWN.has(event)).slice(-count).map(logLine);

// What the newest start found after a kill: the steps it took from Omega's journal, and the step it went on with.
// Null when the harness was never killed, or has not picked its ticket up again yet.
export function restartStory(entries) {
    const start = entries.findLastIndex(({ event }) => event === "harness_start");
    if (start < 1 || entries[start - 1].event === "shutdown") return null;
    const after = entries.slice(start + 1);
    const next = after.findIndex(({ event }) => event === "step_started");
    if (next === -1) return null;
    const { job, step, details } = after[next];
    const replayed = after.slice(0, next).filter(({ event }) => event === "step_replayed").map((entry) => entry.step);
    return { job, replayed, step, ranAgain: details.stepAttempt > 1 };
}
