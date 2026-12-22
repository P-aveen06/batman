import { CLAIM_ORDER, queuePosition } from "./rules.js";

const newId = () => crypto.randomUUID();
const jsonText = (value) => value == null ? null : JSON.stringify(value);
const acceptanceChecksKind = "acceptance_checks";
const liveLease = (task, now, epoch) => `
    SELECT 1 FROM leases WHERE task_id = ${task} AND expires_at > ${now} AND epoch_id = ${epoch}
`;

export function card(row) {
    if (!row) return null;
    const { revision, ...task } = row;
    return {
        ...task,
        autopilot: Boolean(task.autopilot),
        hold_requested: Boolean(task.hold_requested),
        acceptance_checks: JSON.parse(task.acceptance_checks),
    };
}

function event(row) {
    if (!row) return null;
    const details = JSON.parse(row.details);
    // The receipt is stored with the event, but is not part of the public timeline.
    if (row.kind === acceptanceChecksKind && details?.saved_card) {
        return { ...row, details: { count: details.count } };
    }
    return { ...row, details };
}

export async function listTasks(db, now) {
    const { results } = await db.prepare(`
        SELECT tasks.*, (
            SELECT CASE WHEN json_extract(details, '$.status') = 'OK' THEN 'ok' ELSE 'failed' END
            FROM task_events
            WHERE task_id = tasks.id AND kind = 'quality_gate'
            ORDER BY at DESC, rowid DESC LIMIT 1
        ) AS last_gate,
        CASE WHEN tasks.run_status = 'running' AND (leases.expires_at IS NULL OR leases.expires_at <= ?)
            THEN COALESCE(leases.expires_at, tasks.updated_at)
        END AS stalled_since
        FROM tasks LEFT JOIN leases ON leases.task_id = tasks.id
        ORDER BY tasks."column", tasks.position, tasks.id
    `).bind(now).all();
    return results.map((row) => ({ ...card(row), stalled: row.stalled_since !== null }));
}

export function getTask(db, id) {
    return db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first();
}

export async function createTask(db, input, now, actor) {
    const id = newId();
    const [inserted] = await db.batch([
        db.prepare(`
            INSERT INTO tasks (id, title, description, position, autopilot, created_at, updated_at, revision)
            VALUES (?, ?, ?, (SELECT COUNT(*) + 1 FROM tasks WHERE "column" = 'todo'), ?, ?, ?, ?)
            RETURNING *
        `).bind(id, input.title, input.description ?? "", Number(input.autopilot ?? false), now, now, newId()),
        db.prepare(`
            INSERT INTO task_events (id, task_id, at, actor, kind, summary)
            VALUES (?, ?, ?, ?, 'created', 'Created card')
        `).bind(newId(), id, now, actor),
    ]);
    return card(inserted.results[0]);
}

export async function patchTask(db, id, input, now) {
    const row = await db.prepare(`
        UPDATE tasks SET title = COALESCE(?, title), description = COALESCE(?, description),
            autopilot = COALESCE(?, autopilot), acceptance_checks = COALESCE(?, acceptance_checks),
            updated_at = ?, revision = ?
        WHERE id = ? RETURNING *
    `).bind(input.title ?? null, input.description ?? null, input.autopilot == null ? null : Number(input.autopilot),
        jsonText(input.acceptance_checks), now, newId(), id).first();
    return card(row);
}

function healthStatus(row) {
    if (!row) return null;
    const failures = JSON.parse(row.failures);
    return { healthy: failures.length === 0, failures, checked_at: row.checked_at };
}

export async function getHarnessHealth(db) {
    return healthStatus(await db.prepare("SELECT failures, checked_at FROM harness_health WHERE id = 1").first());
}

export async function saveHarnessHealth(db, now, failures) {
    const row = await db.prepare(`
        INSERT INTO harness_health (id, failures, checked_at) VALUES (1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET failures = excluded.failures, checked_at = excluded.checked_at
        RETURNING failures, checked_at
    `).bind(jsonText(failures), now).first();
    return healthStatus(row);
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

export async function appendEvent(db, taskId, now, entry, epoch = null) {
    const id = newId();
    const key = entry.idempotency_key ?? null;
    const [, read] = await db.batch([
        db.prepare(`
            INSERT INTO task_events (id, task_id, at, actor, kind, summary, details, idempotency_key)
            SELECT ?1, id, ?2, ?3, ?4, ?5, ?6, ?7 FROM tasks WHERE id = ?8
                AND (?9 IS NULL OR EXISTS (${liveLease("?8", "?2", "?9")}))
            ON CONFLICT (idempotency_key) DO NOTHING
        `).bind(id, now, entry.actor, entry.kind, entry.summary, jsonText(entry.details), key, taskId, epoch),
        db.prepare("SELECT * FROM task_events WHERE id = ? OR idempotency_key = ?").bind(id, key),
    ]);
    return event(read.results[0]);
}

// Only the mutation that wrote this revision can shift neighbors, charge usage or log its event.
const changedTask = "SELECT * FROM tasks WHERE id = ?1 AND revision = ?2";

function changeTask(db, task, change, entry, options, revision) {
    const { now, position, quota, lease, metadata, needsYouReason = null } = options;
    const target = queuePosition(task, change, position);
    // A same-column reorder doesn't change the status or dismiss its reason.
    const reason = change.run_status === undefined ? task.needs_you_reason : needsYouReason;
    return db.prepare(`
        UPDATE tasks SET "column" = ?1,
            position = MIN(?2, (SELECT COUNT(*) + 1 FROM tasks WHERE "column" = ?1 AND id <> ?3)),
            run_status = ?4, attempt = ?5, held_from = ?6, hold_requested = ?7,
            remarks = COALESCE(?8, remarks), branch = COALESCE(?9, branch),
            pr_url = COALESCE(?10, pr_url), pr_number = COALESCE(?11, pr_number),
            updated_at = ?12, revision = ?13, needs_you_reason = ?20
        WHERE id = ?3 AND revision = ?14 AND position = ?15
            AND (?16 IS NULL OR COALESCE((SELECT count FROM run_counter WHERE day = ?16), 0) < ?17)
            AND (?18 IS NULL OR EXISTS (
                SELECT 1 FROM leases WHERE task_id = ?3 AND epoch_id = ?18 AND expires_at > ?12
            ))
            AND NOT EXISTS (SELECT 1 FROM task_events WHERE idempotency_key = ?19)
    `).bind(change.column, target, task.id, change.run_status ?? task.run_status,
        change.attempt ?? task.attempt, change.held_from === undefined ? task.held_from : change.held_from,
        Number(change.hold_requested ?? task.hold_requested), metadata?.remarks ?? null, metadata?.branch ?? null,
        metadata?.pr_url ?? null, metadata?.pr_number ?? null, now, revision, task.revision, task.position,
        quota?.day ?? null, quota?.limit ?? null, lease?.epoch_id ?? null, entry.idempotency_key ?? null, reason);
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

export async function commitTransition(db, task, change, entry, options) {
    const { now, quota, lease } = options;
    const revision = newId();
    const batch = [
        changeTask(db, task, change, entry, options, revision),
        shiftQueue(db, task, revision, now),
        transitionEvent(db, task, revision, now, entry),
    ];
    if (quota) batch.push(db.prepare(`
        INSERT INTO run_counter (day, count)
        SELECT ?3, 1 FROM (${changedTask}) WHERE true
        ON CONFLICT (day) DO UPDATE SET count = count + 1
    `).bind(task.id, revision, quota.day));
    if (lease) batch.push(db.prepare(`
        DELETE FROM leases WHERE task_id = ?1 AND epoch_id = ?3 AND EXISTS (${changedTask})
    `).bind(task.id, revision, lease.epoch_id));
    batch.push(db.prepare(changedTask).bind(task.id, revision));
    if (entry.idempotency_key) batch.push(eventByKey(db, entry.idempotency_key));
    const results = await db.batch(batch);
    const savedEvent = entry.idempotency_key ? event(results.pop().results[0]) : null;
    return { task: card(results.pop().results[0]), event: savedEvent };
}

// With the serial pipeline on, a fresh Build card waits for queued or running retries, which never wait on each other.
export async function claimTask(db, holder, now, expiresAt, serialPipeline = true) {
    const epoch = newId();
    const [, , , taskRead, leaseRead] = await db.batch([
        db.prepare(`
            INSERT INTO leases (task_id, holder, job, epoch_id, expires_at)
            SELECT task.id, ?1, CASE task."column" WHEN 'in_pr' THEN 'ship' ELSE task."column" END, ?2, ?3
            FROM tasks AS task LEFT JOIN leases AS lease ON task.id = lease.task_id
            WHERE task."column" IN (?5, ?6, ?7)
                AND (task.run_status = 'queued' OR (task.run_status = 'running' AND lease.expires_at <= ?4))
                AND (lease.task_id IS NULL OR lease.expires_at <= ?4)
                AND (?8 = 0 OR task."column" <> 'build' OR NOT EXISTS (
                    SELECT 1 FROM tasks AS active WHERE active.id <> task.id
                        AND active."column" IN ('validation', 'in_pr') AND active.run_status IN ('queued', 'running')
                ))
                AND (?8 = 0 OR task."column" <> 'build' OR task.attempt > 1 OR NOT EXISTS (
                    SELECT 1 FROM tasks AS retry WHERE retry.id <> task.id
                        AND retry."column" = 'build' AND retry.attempt > 1 AND retry.run_status IN ('queued', 'running')
                ))
            ORDER BY CASE task."column" WHEN ?5 THEN 1 WHEN ?6 THEN 2 ELSE 3 END,
                task.position, task.id
            LIMIT 1
            ON CONFLICT (task_id) DO UPDATE SET holder = excluded.holder, job = excluded.job,
                epoch_id = excluded.epoch_id, expires_at = excluded.expires_at
        `).bind(holder, epoch, expiresAt, now, ...CLAIM_ORDER, Number(serialPipeline)),
        db.prepare(`
            UPDATE tasks SET run_status = 'running', updated_at = ?, revision = ?
            WHERE id = (SELECT task_id FROM leases WHERE epoch_id = ?)
        `).bind(now, newId(), epoch),
        db.prepare(`
            INSERT INTO task_events (id, task_id, at, actor, kind, summary, details)
            SELECT ?, task_id, ?, 'harness', 'picked_up', 'Picked up ' || job,
                json_object('holder', holder, 'job', job, 'epoch_id', epoch_id)
            FROM leases WHERE epoch_id = ?
        `).bind(newId(), now, epoch),
        db.prepare("SELECT * FROM tasks WHERE id = (SELECT task_id FROM leases WHERE epoch_id = ?)").bind(epoch),
        db.prepare("SELECT * FROM leases WHERE epoch_id = ?").bind(epoch),
    ]);
    const lease = leaseRead.results[0];
    return lease ? { task: card(taskRead.results[0]), lease } : null;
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
