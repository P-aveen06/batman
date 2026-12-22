import { COLUMN_TITLES } from "../../columns.js";
import * as db from "../db.js";
import { setAutopilot } from "../db-autopilot.js";
import { getTask } from "../db.js";
import { COLUMNS, isOpenCard, manualMove, retryChange, runDay, runLimitError } from "../rules.js";
import { projectRef } from "../db-projects.js";
import { sessionsOfTask } from "../db-sessions.js";
import { card, blockerCode } from "../task-view.js";
import {
    HttpError, MAX_WRITE_ATTEMPTS, isUniqueError, json, nonBlank, notFound, oneLine, optional, positiveInteger,
    readInput, writeConflict,
} from "../http.js";
import { COLUMN_TYPES, criteriaList, limited, optionalFlag, slug } from "../validate.js";

const actor = "paveen";
const taskFields = {
    description: optional(limited(8000)),
    autopilot: optional(optionalFlag),
    type: optional((value) => COLUMN_TYPES.includes(value)),
    acceptance_criteria: optional(criteriaList),
    out_of_scope: optional(limited(8000)),
};

async function list({ database, now, request }) {
    const project = new URL(request.url).searchParams.get("project") ?? undefined;
    const columns = Object.fromEntries(COLUMNS.map((column) => [column, []]));
    for (const task of await db.listTasks(database, now, project)) columns[task.column].push(task);
    return json(columns);
}

async function detail({ database }, id) {
    const row = await getTask(database, id);
    if (!row) throw notFound();
    const [project, module, blocks, spans, sessions] = await Promise.all([
        projectRef(database, row.project_id),
        row.module_id ? database.prepare(`
            SELECT module.id, module.key, module.title, (SELECT COUNT(*) FROM tasks WHERE module_id = module.id) AS total
            FROM modules AS module WHERE module.id = ?
        `).bind(row.module_id).first() : null,
        blocksOf(database, row),
        database.prepare(`
            SELECT started_at, ended_at, stage, outcome FROM run_spans
            WHERE task_id = ? AND kind = 'work' ORDER BY started_at
        `).bind(id).all(),
        sessionsOfTask(database, id),
    ]);
    return json({
        task: card(row),
        project: { id: project.id, name: project.name, repo: project.repo, sonar_project_key: project.sonar_project_key },
        module: module ? { id: module.id, key: module.key, title: module.title, total: module.total } : null,
        blocks,
        spans: spans.results,
        sessions,
    });
}

// What this card holds up: later unmerged subtasks of its module, and unfinished modules that depend on it.
async function blocksOf(database, row) {
    if (!row.module_id) return { subtasks: 0, modules: [] };
    const subtasks = await database.prepare(`
        SELECT COUNT(*) AS count FROM tasks
        WHERE module_id = ? AND module_position > ? AND merged_at IS NULL
    `).bind(row.module_id, row.module_position).first();
    const { results } = await database.prepare(`
        SELECT module.key, module.title FROM modules AS module
        WHERE module.project_id = ? AND module.id <> ?
            AND EXISTS (SELECT 1 FROM json_each(module.depends_on) AS dependency
                JOIN modules AS own ON own.id = ? AND dependency.value = own.key)
            AND EXISTS (SELECT 1 FROM tasks WHERE module_id = module.id AND merged_at IS NULL)
        ORDER BY module.position
    `).bind(row.project_id, row.module_id, row.module_id).all();
    return { subtasks: subtasks.count, modules: results };
}

async function create({ database, request, now }) {
    const input = await readInput(request, {
        title: nonBlank, project_id: optional(slug(40)), key: optional(slug(60)), ...taskFields,
    });
    const task = { ...input, project_id: input.project_id ?? "todo-app" };
    if (!await projectRef(database, task.project_id)) throw notFound("Project not found");
    if (task.key) {
        const existing = await db.findTaskByKey(database, task.project_id, task.key);
        if (existing) return json(card(existing));
    }
    try {
        return json(await db.createTask(database, { ...task, title: task.title.trim() }, now, actor), 201);
    } catch (error) {
        if (!task.key || !isUniqueError(error)) throw error;
        return json(card(await db.findTaskByKey(database, task.project_id, task.key)));
    }
}

// An open card's autopilot goes through setAutopilot, so its event is logged and a finished stage continues.
async function patch({ database, request, now }, id) {
    const input = await readInput(request, {
        title: optional(nonBlank), acceptance_checks: optional(Array.isArray), ...taskFields,
    });
    const row = await getTask(database, id);
    if (!row) throw notFound();
    const { autopilot, ...fields } = input;
    const viaBatch = autopilot !== undefined && isOpenCard(row);
    if (viaBatch) await setAutopilot(database, row.project_id, { autopilot, taskIds: [id] }, now, actor);
    const task = await db.patchTask(database, id, viaBatch ? fields : input, now);
    if (!task) throw notFound();
    return json(task);
}

async function events({ database }, id) {
    if (!await getTask(database, id)) throw notFound();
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

const retryNotesLimit = 4000;

// Runs the card again with a person's note. The note is the only input a retry takes.
async function retry({ database, request, now }, id) {
    const { notes } = await readInput(request, { notes: optional(limited(retryNotesLimit)) });
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
        const task = await db.getTask(database, id);
        if (!task) throw notFound();
        const trimmed = notes?.trim() || null;
        const change = retryChange(task, blockerCode(task), trimmed);
        if (change.error) throw new HttpError(change.status, change.error);
        const from = task.held_from ?? task.column;
        const entry = {
            actor, kind: "retry", summary: `Retry from ${COLUMN_TITLES[from]} to ${COLUMN_TITLES[change.column]}`,
            details: { from, to: change.column, notes: trimmed },
        };
        const saved = await db.commitTransition(database, task, change, entry, { now });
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
    ["GET", /^\/api\/tasks\/([^/]+)$/, detail],
    ["PATCH", /^\/api\/tasks\/([^/]+)$/, patch],
    ["GET", /^\/api\/tasks\/([^/]+)\/events$/, events],
    ["POST", /^\/api\/tasks\/([^/]+)\/comments$/, comment],
    ["POST", /^\/api\/tasks\/([^/]+)\/move$/, move],
    ["POST", /^\/api\/tasks\/([^/]+)\/retry$/, retry],
    ["GET", /^\/api\/usage$/, usage],
];
