import { COLUMN_TITLES } from "../columns.js";

export const CLAIM_ORDER = ["build", "validation", "in_pr"];
export const COLUMNS = ["todo", ...CLAIM_ORDER, "on_hold"];
export const JOBS = ["build", "validation", "ship"];
export const OUTCOMES = ["done", "red", "paused", "failed", "waiting"];
export const DEFAULT_RETRY_LIMIT = 3;
const RETRY_LIMIT_REASON = "Retry limit reached";

export const nextColumn = { build: "validation", validation: "in_pr" };

// An open card is not merged, and not waiting in In PR as done (a ship result merges it).
export const OPEN_CARD_SQL = `merged_at IS NULL AND NOT ("column" = 'in_pr' AND run_status = 'done')`;
export const isOpenCard = (task) => task.merged_at == null && !(task.column === "in_pr" && task.run_status === "done");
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

function hold(task, runStatus = "paused", values = {}) {
    return enter("on_hold", "hold", {
        run_status: runStatus, held_from: task.column, hold_requested: false, ...values,
    });
}

function moveToTodo(task) {
    if (task.run_status === "running") return refused("Cannot move a running task to To Do");
    const kind = task.column === "on_hold" && task.held_from === "todo" ? "resume" : "moved";
    return enter("todo", kind, {
        attempt: 0, held_from: null, retry_notes: null, retry_limit: Math.min(task.retry_limit, DEFAULT_RETRY_LIMIT),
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

const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

// The validation gate: `done` is ok, `red` takes the harness's gate when it sent one.
function gateFor(job, outcome, gate) {
    if (job !== "validation") return undefined;
    if (outcome === "done") return "ok";
    if (gate === "passed") return "ok";
    return gate === "failed" ? "failed" : null;
}

function redResult(task, job, input) {
    if (job !== "validation") return refused("Only a validation job can report red");
    const last_gate = gateFor(job, "red", input.gate);
    if (task.attempt < task.retry_limit) return enter("build", "result", { attempt: task.attempt + 1, last_gate });
    const detail = trimmed(input.remarks) || RETRY_LIMIT_REASON;
    const blocker = input.blocker ?? { code: "retry_limit", detail };
    return hold(task, "needs_you", { blocker, needs_you_reason: RETRY_LIMIT_REASON, last_gate });
}

function stopped(task, outcome, input) {
    if (outcome === "paused") return { column: task.column, run_status: "paused", kind: "result" };
    const remarks = trimmed(input.remarks);
    const blocker = input.blocker ?? (remarks ? { code: "other", detail: remarks } : null);
    return {
        column: task.column, run_status: "needs_you", kind: "result",
        blocker, needs_you_reason: blocker?.detail ?? null,
    };
}

export function jobResult(task, job, outcome, input = {}) {
    if (task.hold_requested) return hold(task);
    if (outcome === "waiting") return { column: task.column, run_status: "queued", kind: "waiting", wait: input.wait };
    if (outcome === "red") return redResult(task, job, input);
    if (outcome === "done") {
        const change = completed(task, job);
        return change.error ? change : { ...change, last_gate: gateFor(job, "done") };
    }
    return stopped(task, outcome, input);
}

// Sends a card that needs you back to the stage it was held from, or straight to Build on a retry limit.
export function retryChange(task, blockerCode, notes) {
    if (task.run_status !== "needs_you") return refused("Only a card that needs you can be retried");
    const from = task.held_from ?? task.column;
    const values = { run_status: "queued", kind: "retry", held_from: null, retry_notes: notes, needs_you_reason: null };
    const atLimit = blockerCode === "retry_limit" || (task.held_from === "validation" && task.attempt >= task.retry_limit);
    if (!atLimit) return { ...values, column: from };
    return {
        ...values,
        column: "build",
        attempt: task.attempt + 1,
        retry_limit: Math.max(task.retry_limit, task.attempt + 1),
    };
}

// The timeline status of the work span a result closes.
export function spanOutcome(change) {
    if (change.kind === "waiting") return "waiting";
    if (change.run_status === "needs_you") return "needs_you";
    if (change.column === "on_hold") return "on_hold";
    if (change.run_status === "paused") return "paused";
    if (change.column === "in_pr" && change.run_status === "done") return "merged";
    if (change.run_status === "done") return "done";
    return "queued";
}
