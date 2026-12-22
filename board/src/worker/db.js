import { card, event } from "./task-view.js";
import { closeWorkStatements } from "./db-spans.js";
import { queuePosition, spanOutcome } from "./rules.js";
import { normalizeCriteria } from "./validate.js";

export const newId = () => crypto.randomUUID();
const jsonText = (value) => (value == null ? null : JSON.stringify(value));
const acceptanceChecksKind = "acceptance_checks";
const liveLease = (task, now, epoch) => `
    SELECT 1 FROM leases WHERE task_id = ${task} AND expires_at > ${now} AND epoch_id = ${epoch}
`;

export async function listTasks(db, now, projectId) {
    const scoped = projectId !== undefined;
    const statement = db.prepare(`
        SELECT tasks.*, CASE WHEN tasks.run_status = 'running' AND (leases.expires_at IS NULL OR leases.expires_at <= ?1)
            THEN COALESCE(leases.expires_at, tasks.updated_at)
        END AS stalled_since
        FROM tasks LEFT JOIN leases ON leases.task_id = tasks.id
        ${scoped ? "WHERE tasks.project_id = ?2" : ""}
        ORDER BY tasks."column", tasks.position, tasks.id
    `);
    const { results } = await (scoped ? statement.bind(now, projectId) : statement.bind(now)).all();
    return results.map((row) => ({ ...card(row), stalled: row.stalled_since !== null }));
}

export function getTask(db, id) {
    return db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first();
}

export function findTaskByKey(db, projectId, key) {
    return db.prepare("SELECT * FROM tasks WHERE project_id = ? AND key = ?").bind(projectId, key).first();
}

// One statement, used for loose cards and for module subtasks. A module id that no longer exists inserts nothing.
export function insertTask(db, id, task, now) {
    return db.prepare(`
        INSERT INTO tasks (id, project_id, module_id, module_position, key, title, description, type,
            acceptance_criteria, out_of_scope, position, autopilot, created_at, updated_at, revision)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
            (SELECT COUNT(*) + 1 FROM tasks WHERE "column" = 'todo'), ?11, ?12, ?12, ?13
        WHERE ?3 IS NULL OR EXISTS (SELECT 1 FROM modules WHERE id = ?3)
        RETURNING *
    `).bind(id, task.project_id, task.module_id ?? null, task.module_position ?? null, task.key ?? null,
        task.title, task.description ?? "", task.type ?? null, JSON.stringify(normalizeCriteria(task.acceptance_criteria)),
        task.out_of_scope ?? "", Number(task.autopilot ?? false), now, newId());
}

export function createdEvent(db, taskId, now, actor) {
    return db.prepare(`
        INSERT INTO task_events (id, task_id, at, actor, kind, summary)
        SELECT ?1, id, ?2, ?3, 'created', 'Created card' FROM tasks WHERE id = ?4
    `).bind(newId(), now, actor, taskId);
}

export async function createTask(db, task, now, actor) {
    const id = newId();
    const [inserted] = await db.batch([insertTask(db, id, task, now), createdEvent(db, id, now, actor)]);
    return card(inserted.results[0]);
}

export async function patchTask(db, id, input, now) {
    const row = await db.prepare(`
        UPDATE tasks SET title = COALESCE(?, title), description = COALESCE(?, description),
            autopilot = COALESCE(?, autopilot), acceptance_checks = COALESCE(?, acceptance_checks),
            acceptance_criteria = COALESCE(?, acceptance_criteria), out_of_scope = COALESCE(?, out_of_scope),
            type = COALESCE(?, type), updated_at = ?, revision = ?
        WHERE id = ? RETURNING *
    `).bind(input.title ?? null, input.description ?? null, input.autopilot == null ? null : Number(input.autopilot),
        jsonText(input.acceptance_checks), input.acceptance_criteria === undefined ? null
            : JSON.stringify(normalizeCriteria(input.acceptance_criteria)), input.out_of_scope ?? null,
        input.type ?? null, now, newId(), id).first();
    return card(row);
}

export async function usedRuns(db, day) {
    const row = await db.prepare("SELECT count FROM run_counter WHERE day = ?").bind(day).first();
    return row?.count ?? 0;
}

export async function listEvents(db, id) {
    const { results } = await db.prepare(`
        SELECT * FROM task_events WHERE task_id = ? ORDER BY at DESC, rowid DESC
    `).bind(id).all();
    return results.map(event);
}

function eventByKey(db, key) {
    return db.prepare("SELECT * FROM task_events WHERE idempotency_key = ?").bind(key);
}

export async function getEventByKey(db, key) {
    return event(await eventByKey(db, key).first());
}

// A quality gate event also stores the card's latest gate; the update runs only when this call inserted the event.
const gateStatus = (details) => (details?.status === "OK" ? "ok" : "failed");

export async function appendEvent(db, taskId, now, entry, epoch = null) {
    const id = newId();
    const key = entry.idempotency_key ?? null;
    const batch = [
        db.prepare(`
            INSERT INTO task_events (id, task_id, at, actor, kind, summary, details, idempotency_key)
            SELECT ?1, id, ?2, ?3, ?4, ?5, ?6, ?7 FROM tasks WHERE id = ?8
                AND (?9 IS NULL OR EXISTS (${liveLease("?8", "?2", "?9")}))
            ON CONFLICT (idempotency_key) DO NOTHING
        `).bind(id, now, entry.actor, entry.kind, entry.summary, jsonText(entry.details), key, taskId, epoch),
    ];
    if (entry.kind === "quality_gate") {
        batch.push(db.prepare(`
            UPDATE tasks SET last_gate = ?1 WHERE id = ?2 AND EXISTS (SELECT 1 FROM task_events WHERE id = ?3)
        `).bind(gateStatus(entry.details), taskId, id));
    }
    batch.push(db.prepare("SELECT * FROM task_events WHERE id = ? OR idempotency_key = ?").bind(id, key));
    const results = await db.batch(batch);
    return event(results.at(-1).results[0]);
}

// Only the mutation that wrote this revision can shift neighbors, charge usage or log its event.
const changedTask = "SELECT * FROM tasks WHERE id = ?1 AND revision = ?2";
const TRANSITION_COLUMNS = [
    "column", "run_status", "attempt", "retry_limit", "held_from", "hold_requested", "remarks", "branch", "pr_url",
    "pr_number", "needs_you_reason", "retry_notes", "wait_code", "resume_at", "blocker", "last_gate",
    "stage_entered_at", "merged_at", "updated_at", "revision",
];

// A ship result that leaves the card in In PR as done merges it; leaving In PR clears the mark.
function mergedAt(task, change, real, now) {
    if (!real) return task.merged_at;
    if (change.column === "in_pr") return change.run_status === "done" ? now : task.merged_at;
    return null;
}

function transitionValues(task, change, { now, metadata = {} }, revision) {
    const real = change.run_status !== undefined;
    return {
        column: change.column,
        run_status: change.run_status ?? task.run_status,
        attempt: change.attempt ?? task.attempt,
        retry_limit: change.retry_limit ?? task.retry_limit,
        held_from: change.held_from === undefined ? task.held_from : change.held_from,
        hold_requested: Number(change.hold_requested ?? task.hold_requested),
        remarks: metadata.remarks ?? task.remarks,
        branch: metadata.branch ?? task.branch,
        pr_url: metadata.pr_url ?? task.pr_url,
        pr_number: metadata.pr_number ?? task.pr_number,
        needs_you_reason: real ? change.needs_you_reason ?? null : task.needs_you_reason,
        retry_notes: change.retry_notes === undefined ? task.retry_notes : change.retry_notes,
        wait_code: real ? change.wait?.code ?? null : task.wait_code,
        resume_at: real ? change.wait?.resume_at ?? null : task.resume_at,
        blocker: real ? jsonText(change.blocker ?? null) : task.blocker,
        last_gate: change.last_gate === undefined ? task.last_gate : change.last_gate,
        stage_entered_at: real && change.column !== task.column ? now : task.stage_entered_at,
        merged_at: mergedAt(task, change, real, now),
        updated_at: now,
        revision,
    };
}

function changeTask(db, task, change, entry, options, revision) {
    const { now, position, quota, lease } = options;
    const values = transitionValues(task, change, options, revision);
    const target = queuePosition(task, change, position);
    const assignments = TRANSITION_COLUMNS.map((name) => `"${name}" = ?`).join(", ");
    return db.prepare(`
        UPDATE tasks SET "position" = MIN(?, (SELECT COUNT(*) + 1 FROM tasks WHERE "column" = ? AND id <> ?)),
            ${assignments}
        WHERE id = ? AND revision = ? AND position = ?
            AND (? IS NULL OR COALESCE((SELECT count FROM run_counter WHERE day = ?), 0) < ?)
            AND (? IS NULL OR EXISTS (
                SELECT 1 FROM leases WHERE task_id = ? AND epoch_id = ? AND expires_at > ?
            ))
            AND NOT EXISTS (SELECT 1 FROM task_events WHERE idempotency_key = ?)
    `).bind(target, values.column, task.id, ...TRANSITION_COLUMNS.map((name) => values[name]),
        task.id, task.revision, task.position,
        quota?.day ?? null, quota?.day ?? null, quota?.limit ?? null,
        lease?.epoch_id ?? null, task.id, lease?.epoch_id ?? null, now,
        entry.idempotency_key ?? null);
}

function shiftQueue(db, task, revision, now) {
    // Materialize the moved row so both halves of a cross-column move use the same destination.
    return db.prepare(`
        WITH moved AS MATERIALIZED (${changedTask})
        UPDATE tasks AS neighbor SET position = neighbor.position + CASE
            WHEN neighbor."column" = moved."column" AND neighbor.position >= moved.position
                AND (moved."column" <> ?3 OR moved.position < ?4) THEN 1
            ELSE -1 END,
            updated_at = ?5
        FROM moved
        WHERE neighbor.id <> moved.id AND (
            (neighbor."column" = ?3 AND neighbor.position > ?4
                AND (moved."column" <> ?3 OR neighbor.position <= moved.position))
            OR (neighbor."column" = moved."column" AND neighbor.position >= moved.position
                AND (moved."column" <> ?3 OR neighbor.position < ?4))
        )
    `).bind(task.id, revision, task.column, task.position, now);
}

function transitionEvent(db, task, revision, now, entry) {
    return db.prepare(`
        INSERT INTO task_events (id, task_id, at, actor, kind, summary, details, idempotency_key)
        SELECT ?3, changed.id, ?4, ?5, ?6, ?7, ?8, ?9 FROM (${changedTask}) AS changed
    `).bind(task.id, revision, newId(), now, entry.actor, entry.kind, entry.summary,
        jsonText(entry.details), entry.idempotency_key ?? null);
}

export async function saveAcceptanceChecks(db, task, { acceptance_checks, idempotency_key }, now, epoch) {
    const revision = newId();
    const savedCard = { ...card(task), acceptance_checks, updated_at: now };
    const count = acceptance_checks.length;
    const entry = {
        actor: "harness", kind: acceptanceChecksKind, summary: `Saved ${count} acceptance checks`,
        details: { count, saved_card: savedCard }, idempotency_key,
    };
    const [, , read] = await db.batch([
        db.prepare(`
            UPDATE tasks SET acceptance_checks = ?1, updated_at = ?2, revision = ?3
            WHERE id = ?4 AND revision = ?5 AND position = ?6 AND attempt = 1
                AND EXISTS (${liveLease("?4", "?2", "?7")} AND job = 'build')
                AND NOT EXISTS (SELECT 1 FROM task_events WHERE idempotency_key = ?8)
        `).bind(jsonText(acceptance_checks), now, revision, task.id, task.revision, task.position, epoch, idempotency_key),
        transitionEvent(db, task, revision, now, entry),
        eventByKey(db, idempotency_key),
    ]);
    const receipt = read.results[0];
    if (!receipt) return null;
    const saved = JSON.parse(receipt.details)?.saved_card;
    return { task: receipt.kind === acceptanceChecksKind && receipt.task_id === task.id ? saved : null };
}

// Commits one transition. A result (lease given) also closes its work span and releases the lease.
export async function commitTransition(db, task, change, entry, options) {
    const { now, quota, lease } = options;
    const revision = newId();
    const batch = [
        changeTask(db, task, change, entry, options, revision),
        shiftQueue(db, task, revision, now),
        transitionEvent(db, task, revision, now, entry),
    ];
    if (quota) {
        batch.push(db.prepare(`
            INSERT INTO run_counter (day, count)
            SELECT ?3, 1 FROM (${changedTask}) WHERE true
            ON CONFLICT (day) DO UPDATE SET count = count + 1
        `).bind(task.id, revision, quota.day));
    }
    if (lease) {
        batch.push(...closeWorkStatements(db, {
            epoch: lease.epoch_id, endedAt: now, outcome: spanOutcome(change), taskId: task.id, revision,
        }));
        batch.push(db.prepare(`
            DELETE FROM leases WHERE task_id = ?1 AND epoch_id = ?3 AND EXISTS (${changedTask})
        `).bind(task.id, revision, lease.epoch_id));
    }
    const readIndex = batch.length;
    batch.push(db.prepare(changedTask).bind(task.id, revision));
    if (entry.idempotency_key) batch.push(eventByKey(db, entry.idempotency_key));
    const results = await db.batch(batch);
    const savedEvent = entry.idempotency_key ? event(results.at(-1).results[0]) : null;
    return { task: card(results[readIndex].results[0]), event: savedEvent };
}

export function activeLease(db, id, now, epoch) {
    return db.prepare(`
        SELECT * FROM leases WHERE task_id = ?1 AND expires_at > ?2 AND (?3 IS NULL OR epoch_id = ?3)
    `).bind(id, now, epoch).first();
}

export async function heartbeat(db, id, now, expiresAt, epoch) {
    const lease = await db.prepare(`
        UPDATE leases SET expires_at = MAX(expires_at, ?1)
        WHERE task_id = ?2 AND expires_at > ?3 AND (?4 IS NULL OR epoch_id = ?4)
        RETURNING (SELECT hold_requested FROM tasks WHERE id = ?2) AS hold_requested
    `).bind(expiresAt, id, now, epoch).first();
    return lease ? { hold_requested: Boolean(lease.hold_requested) } : null;
}

export async function getHarnessHealth(db) {
    return healthStatus(await db.prepare("SELECT failures, checked_at FROM harness_health WHERE id = 1").first());
}

function healthStatus(row) {
    if (!row) return null;
    const failures = JSON.parse(row.failures);
    return { healthy: failures.length === 0, failures, checked_at: row.checked_at };
}

export async function saveHarnessHealth(db, now, failures) {
    const row = await db.prepare(`
        INSERT INTO harness_health (id, failures, checked_at) VALUES (1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET failures = excluded.failures, checked_at = excluded.checked_at
        RETURNING failures, checked_at
    `).bind(jsonText(failures), now).first();
    return healthStatus(row);
}
