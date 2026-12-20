import { COLUMN_TITLES } from "../columns.js";
import { isOutOfTries } from "../task-state.js";

export const CLAIM_ORDER = ["build", "validation", "in_pr"];
export const COLUMNS = ["todo", ...CLAIM_ORDER, "on_hold"];
export const JOBS = ["build", "validation", "ship"];
export const OUTCOMES = ["done", "red", "paused", "failed"];

const nextColumn = { build: "validation", validation: "in_pr" };
const refused = (error) => ({ status: 409, error });

export function runDay(now, timeZone) {
    const parts = new Intl.DateTimeFormat("en", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now);
    const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${year}-${month}-${day}`;
}

export function runLimitError(used, limit) {
    if (used >= limit) return { status: 429, error: `${used} of ${limit} runs used today` };
    return null;
}

export function queuePosition(task, change, requested) {
    if (change.kind === "hold_requested") return task.position;
    return requested ?? (task.column === change.column ? task.position : Number.MAX_SAFE_INTEGER);
}

function enter(column, kind, values = {}) {
    return { column, run_status: column === "todo" ? "idle" : "queued", kind, ...values };
}

function startBuild(task, kind, values = {}) {
    return enter("build", kind, { attempt: Math.max(1, task.attempt), countRun: true, ...values });
}

function hold(task, runStatus = "paused") {
    return enter("on_hold", "hold", {
        run_status: runStatus, held_from: task.column, hold_requested: false,
    });
}

function moveToTodo(task) {
    if (task.run_status === "running") return refused("Cannot move a running task to To Do");
    return enter("todo", "moved", { attempt: 0, held_from: null, run_number: task.run_number + 1 });
}

export function retryWithNotes(task) {
    if (!isOutOfTries(task)) return refused("Only cards on hold and out of tries can retry with notes");
    return startBuild(task, "retry_with_notes", {
        attempt: task.attempt + 1, retry_limit: task.retry_limit + 1, held_from: null,
    });
}

export function manualMove(task, to) {
    const from = task.column;
    if (to === from) return { column: from, kind: "moved" };
    if (to === "todo") return moveToTodo(task);
    if (from === "on_hold" && to === task.held_from) {
        const values = { held_from: null };
        return to === "build" ? startBuild(task, "resume", values) : enter(to, "resume", values);
    }
    if (to === "on_hold") {
        return task.run_status === "running"
            ? { column: from, hold_requested: true, kind: "hold_requested" }
            : hold(task);
    }
    if (from === "todo" && to === "build") return startBuild(task, "moved");
    if (to === nextColumn[from]) {
        return task.run_status === "done" ? enter(to, "moved") : refused(`${COLUMN_TITLES[from]} job is not done`);
    }
    return refused(`Cannot move from ${COLUMN_TITLES[from]} to ${COLUMN_TITLES[to]}`);
}

function completed(task, job) {
    const next = nextColumn[task.column];
    if (next && (task.autopilot || (job === "build" && task.attempt > 1))) return enter(next, "result");
    return { column: task.column, run_status: "done", kind: "result" };
}

export function jobResult(task, job, outcome) {
    if (task.hold_requested) return hold(task);
    if (outcome === "red") {
        if (job !== "validation") return refused("Only a validation job can report red");
        if (task.attempt >= task.retry_limit) return hold(task, "needs_you");
        return enter("build", "result", { attempt: task.attempt + 1 });
    }
    if (outcome === "done") return completed(task, job);
    return { column: task.column, run_status: outcome === "paused" ? "paused" : "needs_you", kind: "result" };
}
