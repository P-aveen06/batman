import { COLUMN_TITLES } from "../../columns.js";
import * as db from "../db.js";
import { COLUMNS, manualMove, runDay, runLimitError } from "../rules.js";
import {
    HttpError, MAX_WRITE_ATTEMPTS, json, nonBlank, notFound, oneLine, optional,
    positiveInteger, readInput, text, writeConflict,
} from "../http.js";

const actor = "paveen";
const taskFields = {
    description: optional(text),
    autopilot: optional((value) => typeof value === "boolean"),
};

async function list({ database, now }) {
    const columns = Object.fromEntries(COLUMNS.map((column) => [column, []]));
    for (const task of await db.listTasks(database, now)) columns[task.column].push(task);
    return json(columns);
}

async function create({ database, request, now }) {
    const input = await readInput(request, { title: nonBlank, ...taskFields });
    return json(await db.createTask(database, input, now, actor), 201);
}

async function patch({ database, request, now }, id) {
    const input = await readInput(request, {
        title: optional(nonBlank), ...taskFields, acceptance_checks: optional(Array.isArray),
    });
    const task = await db.patchTask(database, id, input, now);
    if (!task) throw notFound();
    return json(task);
}

async function events({ database }, id) {
    if (!await db.getTask(database, id)) throw notFound();
    return json(await db.listEvents(database, id));
}

async function comment({ database, request, now }, id) {
    const input = await readInput(request, { text: nonBlank });
    const saved = await db.appendEvent(database, id, now, {
        actor, kind: "comment", summary: oneLine(input.text), details: { text: input.text },
    });
    if (!saved) throw notFound();
    return json(saved, 201);
}

function dailyQuota({ config, clock }) {
    return { day: runDay(clock, config.runDayTimeZone), limit: config.runLimit };
}

async function usage(context) {
    const { day, limit } = dailyQuota(context);
    return json({ day, used: await db.usedRuns(context.database, day), limit });
}

async function ensureAllowance(database, quota) {
    const refused = runLimitError(await db.usedRuns(database, quota.day), quota.limit);
    if (refused) throw new HttpError(refused.status, refused.error);
}

function moveEvent(task, change) {
    const { column: from } = task;
    const { kind, column: to } = change;
    let summary = `${from} → ${to}`;
    if (kind === "moved") summary = `Moved from ${COLUMN_TITLES[from]} to ${COLUMN_TITLES[to]}`;
    if (kind === "hold_requested") summary = `Hold requested in ${from}`;
    return { actor, kind, summary, details: { from, to } };
}

async function move(context, id) {
    const { database, request, now } = context;
    const { to, position } = await readInput(request, {
        to: (value) => COLUMNS.includes(value), position: optional(positiveInteger),
    });
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
        const task = await db.getTask(database, id);
        if (!task) throw notFound();
        const change = manualMove(task, to);
        if (change.error) throw new HttpError(change.status, change.error);
        const quota = change.countRun ? dailyQuota(context) : null;
        if (quota) await ensureAllowance(database, quota);
        const saved = await db.commitTransition(database, task, change, moveEvent(task, change), { now, quota, position });
        if (saved.task) return json(saved.task);
    }
    throw writeConflict();
}

async function health({ database }) {
    return json(await db.getHarnessHealth(database));
}

export const taskRoutes = [
    ["GET", /^\/api\/health$/, health],
    ["GET", /^\/api\/tasks$/, list],
    ["POST", /^\/api\/tasks$/, create],
    ["PATCH", /^\/api\/tasks\/([^/]+)$/, patch],
    ["GET", /^\/api\/tasks\/([^/]+)\/events$/, events],
    ["POST", /^\/api\/tasks\/([^/]+)\/comments$/, comment],
    ["POST", /^\/api\/tasks\/([^/]+)\/move$/, move],
    ["GET", /^\/api\/usage$/, usage],
];
