import { COLUMN_TITLES } from "../columns.js";
import { commitTransition, getTask } from "./db.js";
import { MAX_WRITE_ATTEMPTS } from "./http.js";
import { OPEN_CARD_SQL, manualMove, nextColumn } from "./rules.js";

// The cards one call targets: every open card of the project, or only the listed ids (?2 is a JSON array or null).
const TARGET = `project_id = ?1 AND ${OPEN_CARD_SQL} AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))`;
const newRevision = "lower(hex(randomblob(16)))";

// True when some listed id is not a card of this project.
export async function hasUnknownTasks(db, projectId, taskIds) {
    const row = await db.prepare(`
        SELECT COUNT(*) AS found FROM tasks WHERE project_id = ?1 AND id IN (SELECT value FROM json_each(?2))
    `).bind(projectId, JSON.stringify(taskIds)).first();
    return row.found < taskIds.length;
}

// Turning it on carries on a card that finished its stage while autopilot was off, exactly as a manual move would.
async function continueStage(db, id, actor, now) {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
        const task = await getTask(db, id);
        const to = task && nextColumn[task.column];
        if (!to || task.run_status !== "done" || !task.autopilot) return;
        const change = manualMove(task, to);
        if (change.error) return;
        const entry = {
            actor, kind: "moved", summary: `Autopilot moved it from ${COLUMN_TITLES[task.column]} to ${COLUMN_TITLES[to]}`,
            details: { from: task.column, to },
        };
        const saved = await commitTransition(db, task, change, entry, { now });
        if (saved.task) return;
    }
}

async function continueWaiting(db, projectId, scope, actor, now) {
    const { results } = await db.prepare(`
        SELECT id FROM tasks WHERE ${TARGET} AND autopilot = 1 AND "column" IN ('build', 'validation')
            AND run_status = 'done'
        ORDER BY position, id
    `).bind(projectId, scope).all();
    for (const { id } of results) await continueStage(db, id, actor, now);
}

// One batch: an event per card that changes (inserted before the update), then the update, then the module flags
// when the whole project is meant. Returns how many open cards really changed.
export async function setAutopilot(db, projectId, { autopilot, taskIds = null }, now, actor) {
    const scope = taskIds === null ? null : JSON.stringify(taskIds);
    const value = Number(autopilot);
    const summary = autopilot ? "Autopilot turned on" : "Autopilot turned off";
    const batch = [
        db.prepare(`
            INSERT INTO task_events (id, task_id, at, actor, kind, summary)
            SELECT lower(hex(randomblob(16))), id, ?3, ?4, 'autopilot', ?5 FROM tasks
            WHERE ${TARGET} AND autopilot <> ?6
        `).bind(projectId, scope, now, actor, summary, value),
        db.prepare(`
            UPDATE tasks SET autopilot = ?6, updated_at = ?3, revision = ${newRevision}
            WHERE ${TARGET} AND autopilot <> ?6
        `).bind(projectId, scope, now, actor, summary, value),
    ];
    if (taskIds === null) {
        batch.push(db.prepare(`
            UPDATE modules SET autopilot = ?1, updated_at = ?2 WHERE project_id = ?3 AND autopilot <> ?1
        `).bind(value, now, projectId));
    }
    const [logged] = await db.batch(batch);
    if (autopilot) await continueWaiting(db, projectId, scope, actor, now);
    return logged.meta.changes;
}
