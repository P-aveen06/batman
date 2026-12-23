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

// Each step in plain words: what it leaves behind (null when that's nothing worth naming), and what it does.
const STEP_WORDS = {
    "01-prepare-branch": ["the branch", "preparing the branch"],
    "02-plan": ["the plan", "planning"],
    "03-run-tirion": ["the code", "writing the code"],
    "04-check": ["the test results", "running the tests"],
    "05-fix-if-needed": [null, "looking for failed tests to fix"],
    "06-remarks": ["the notes", "writing the notes"],
    "01-e2e-check": ["the check of the new page", "checking the new page"],
    "02-push": ["the pushed branch", "pushing the branch"],
    "03-draft-pr": ["the draft pull request", "opening the draft pull request"],
    "04-wait-analysis": ["the scan", "waiting for the scan"],
    "05-read-gate": ["the gate's result", "reading the gate's result"],
    "06-findings": [null, "reading the findings"],
    "07-fix-brief": [null, "looking for findings to fix"],
    "08-decide": ["the decision", "deciding if the ticket passes"],
    "01-write-pr": ["the pull request text", "writing the pull request text"],
    "02-ready-pr": [null, "marking the pull request as ready"],
    "03-merge-card": ["the merge", "merging the ticket"],
    "04-update-morning-pr": ["the morning pull request", "updating the morning pull request"],
    "05-post-link": [null, "adding the link to the ticket"],
};
const EARLIER_JOBS = { build: [], validation: ["the finished build"], ship: ["the finished build", "the passed checks"] };
const list = new Intl.ListFormat("en-GB");

// The restart story for the page, in two lines. It stays there after the step is over, so it speaks of the past.
export function restartText(story) {
    if (!story) return null;
    const { job, replayed, step, ranAgain } = story;
    const kept = [...EARLIER_JOBS[job], ...replayed.map((name) => STEP_WORDS[name][0]).filter(Boolean)];
    if (!ranAgain && job === "build" && !replayed.length) {
        return `Batman is running again.\nThe kill cut nothing off. It went on with ${STEP_WORDS[step][1]}.`;
    }
    return ["Batman picked up where it stopped.", [
        kept.length ? `Kept from before the kill: ${list.format(kept)}.` : "The kill came before the first step was finished.",
        `It went on with ${STEP_WORDS[step][1]}.`,
        ranAgain ? "Only that step started over, because the kill cut it off." : "",
    ].filter(Boolean).join(" ")].join("\n");
}
