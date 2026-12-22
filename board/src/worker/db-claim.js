import { card } from "./task-view.js";
import { commitTransition, getTask, newId, usedRuns } from "./db.js";
import { closePauses, expireWorkStatements, setHarnessState, touch } from "./db-spans.js";
import { manualMove, runDay, runLimitError } from "./rules.js";

const MAX_ROUNDS = 3;

// Rank 1 expired leases, 2 retries, 3 validation, 4 In PR, 5 fresh Build cards (see README "Claim order").
const RANK = `CASE
    WHEN task.run_status = 'running' THEN 1
    WHEN task."column" = 'build' AND task.attempt > 1 THEN 2
    WHEN task."column" = 'validation' THEN 3
    WHEN task."column" = 'in_pr' THEN 4
    ELSE 5 END`;

// Serial pipeline, per project: a fresh Build card waits for active validation or In PR work and for retries.
const SERIAL_RULES = `
    AND (task."column" <> 'build' OR task.attempt > 1 OR NOT EXISTS (
        SELECT 1 FROM tasks AS active WHERE active.project_id = task.project_id AND active.id <> task.id
            AND active."column" IN ('validation', 'in_pr') AND active.run_status IN ('queued', 'running')))
    AND (task."column" <> 'build' OR task.attempt > 1 OR NOT EXISTS (
        SELECT 1 FROM tasks AS retry WHERE retry.project_id = task.project_id AND retry.id <> task.id
            AND retry."column" = 'build' AND retry.attempt > 1 AND retry.run_status IN ('queued', 'running')))`;

// A queued card waiting for a later resume_at holds back the fresh cards of its project.
const RESUME_RULE = `
    AND (task."column" <> 'build' OR task.attempt > 1 OR NOT EXISTS (
        SELECT 1 FROM tasks AS waiting WHERE waiting.project_id = task.project_id
            AND waiting.run_status = 'queued' AND waiting.resume_at > ?2))`;

const CANDIDATES = `
    FROM tasks AS task
    JOIN projects AS project ON project.id = task.project_id
    LEFT JOIN leases AS lease ON lease.task_id = task.id
    WHERE task.project_id IN (SELECT value FROM json_each(?1))
        AND task."column" IN ('build', 'validation', 'in_pr')
        AND task.run_status IN ('queued', 'running')
        AND (task.run_status = 'queued' OR lease.expires_at <= ?2)
        AND (lease.task_id IS NULL OR lease.expires_at <= ?2)
        AND (task.resume_at IS NULL OR task.resume_at <= ?2)
        ${RESUME_RULE}`;

function queueOrder(serial) {
    if (!serial) return `CASE task."column" WHEN 'build' THEN 1 WHEN 'validation' THEN 2 ELSE 3 END, task.position, task.id`;
    return `${RANK}, project.last_started_at IS NOT NULL, project.last_started_at, project.position, task.position, task.id`;
}

function queueSql(serial) {
    return `${CANDIDATES}${serial ? SERIAL_RULES : ""}`;
}

function insertLeaseStatement(db, args) {
    return db.prepare(`
        INSERT INTO leases (task_id, holder, job, epoch_id, expires_at)
        SELECT task.id, ?3, CASE task."column" WHEN 'in_pr' THEN 'ship' ELSE task."column" END, ?4, ?5
        ${queueSql(args.serial)}
        ORDER BY ${queueOrder(args.serial)}
        LIMIT 1
        ON CONFLICT (task_id) DO UPDATE SET holder = excluded.holder, job = excluded.job,
            epoch_id = excluded.epoch_id, expires_at = excluded.expires_at
    `).bind(args.projects, args.now, args.holder, args.epoch, args.expiresAt);
}

// One batch: close the spans of expired leases, take the lease, start the card, open its work span,
// and stamp the project when a first attempt starts.
async function claimQueued(db, args) {
    const { now, epoch, leaseMinutes } = args;
    const expired = await db.prepare("SELECT task_id, epoch_id, expires_at FROM leases WHERE expires_at <= ?1")
        .bind(now).all();
    const batch = expired.results.flatMap((lease) => expireWorkStatements(db, lease, leaseMinutes));
    batch.push(
        insertLeaseStatement(db, args),
        db.prepare(`
            UPDATE tasks SET run_status = 'running', updated_at = ?1, revision = ?2
            WHERE id = (SELECT task_id FROM leases WHERE epoch_id = ?3)
        `).bind(now, newId(), epoch),
        db.prepare(`
            INSERT INTO task_events (id, task_id, at, actor, kind, summary, details)
            SELECT ?1, task_id, ?2, 'harness', 'picked_up', 'Picked up ' || job,
                json_object('holder', holder, 'job', job, 'epoch_id', epoch_id)
            FROM leases WHERE epoch_id = ?3
        `).bind(newId(), now, epoch),
        db.prepare(`
            INSERT INTO run_spans (id, kind, project_id, task_id, attempt, stage, epoch_id, started_at)
            SELECT ?1, 'work', task.project_id, task.id, task.attempt, lease.job, lease.epoch_id, ?2
            FROM leases AS lease JOIN tasks AS task ON task.id = lease.task_id
            WHERE lease.epoch_id = ?3
        `).bind(newId(), now, epoch),
        db.prepare(`
            UPDATE projects SET last_started_at = ?1 WHERE id = (
                SELECT task.project_id FROM leases AS lease JOIN tasks AS task ON task.id = lease.task_id
                WHERE lease.epoch_id = ?2 AND task."column" = 'build' AND task.attempt = 1
            )
        `).bind(now, epoch),
        db.prepare("SELECT * FROM tasks WHERE id = (SELECT task_id FROM leases WHERE epoch_id = ?)").bind(epoch),
        db.prepare("SELECT * FROM leases WHERE epoch_id = ?").bind(epoch),
    );
    const results = await db.batch(batch);
    const lease = results.at(-1).results[0];
    return lease ? { task: card(results.at(-2).results[0]), lease } : null;
}

// Step 6: the next To Do card, at most one per running project (busy = the project has no queued or running card).
// Drives from the running projects, then their modules (each module's first unmerged subtask) and the loose To Do
// cards, so it reads a few rows per module and never every To Do row. ignoreTaskId names a card that is leased now:
// it counts as merged, so its module's next subtask is the head and its dependents are not held back by it.
export function todoCandidate(db, projects, busy = true, ignoreTaskId = null) {
    const busyRule = busy
        ? "AND NOT EXISTS (SELECT 1 FROM tasks AS busy WHERE busy.project_id = project.id AND busy.run_status IN ('queued', 'running'))"
        : "";
    return db.prepare(`
        WITH ready AS (
            SELECT project.id, project.last_started_at, project.position FROM projects AS project
            WHERE project.id IN (SELECT value FROM json_each(?1)) AND project.state = 'running' ${busyRule}
        ),
        heads AS (
            SELECT module.id, module.project_id, module.position, module.depends_on, ready.last_started_at,
                ready.position AS project_position,
                (SELECT first.id FROM tasks AS first WHERE first.module_id = module.id AND first.merged_at IS NULL
                    AND first.id IS NOT ?2 ORDER BY first.module_position LIMIT 1) AS head_id
            FROM ready JOIN modules AS module ON module.project_id = ready.id
            WHERE NOT EXISTS (
                SELECT 1 FROM modules AS needed JOIN tasks AS pending ON pending.module_id = needed.id AND pending.merged_at IS NULL
                    AND pending.id IS NOT ?2
                WHERE needed.project_id = module.project_id AND needed.key IN (SELECT value FROM json_each(module.depends_on)))
        ),
        candidates AS (
            SELECT task.id, ready.last_started_at AS started, ready.position AS project_position,
                0 AS in_module, NULL AS module_order, task.position AS task_position
            FROM ready JOIN tasks AS task INDEXED BY tasks_loose_todo ON task.project_id = ready.id
            WHERE task.module_id IS NULL AND task."column" = 'todo' AND task.run_status = 'idle' AND task.autopilot = 1
            UNION ALL
            SELECT head.id, heads.last_started_at, heads.project_position, 1, heads.position, head.position
            FROM heads JOIN tasks AS head ON head.id = heads.head_id
            WHERE head."column" = 'todo' AND head.run_status = 'idle' AND head.autopilot = 1
        )
        SELECT id FROM candidates
        ORDER BY started IS NOT NULL, started, project_position, in_module, module_order, task_position, id
        LIMIT 1
    `).bind(projects, ignoreTaskId);
}

// Moves the candidate to Build exactly as a manual move does (one run, counted atomically).
async function pickTodo(context, args) {
    const { database: db, now, config, clock } = context;
    const day = runDay(clock, config.runDayTimeZone);
    if (runLimitError(await usedRuns(db, day), config.runLimit)) return false;
    const candidate = await todoCandidate(db, args.projects).first();
    if (!candidate) return false;
    const task = await getTask(db, candidate.id);
    const change = manualMove(task, "build");
    if (change.error) return false;
    const entry = {
        actor: "harness", kind: "moved", summary: "Autopilot moved it from To Do to Build",
        details: { from: "todo", to: "build" },
    };
    const saved = await commitTransition(db, task, change, entry, { now, quota: { day, limit: config.runLimit } });
    return Boolean(saved.task);
}

async function moduleForClaim(db, moduleId) {
    if (!moduleId) return null;
    const module = await db.prepare("SELECT id, key, title, goal, acceptance_criteria FROM modules WHERE id = ?")
        .bind(moduleId).first();
    const { results } = await db.prepare(`
        SELECT id, title, merged_at FROM tasks WHERE module_id = ? ORDER BY module_position
    `).bind(moduleId).all();
    const tasks = results.map(({ id, title, merged_at }) => ({ id, title, state: merged_at ? "merged" : "open" }));
    return { ...module, acceptance_criteria: JSON.parse(module.acceptance_criteria), tasks };
}

async function claimResponse(db, claimed) {
    const { task, lease } = claimed;
    const project = await db.prepare(`
        SELECT id, name, repo, base_branch, integration_branch, sonar_project_key FROM projects WHERE id = ?
    `).bind(task.project_id).first();
    return { task, lease, project, module: await moduleForClaim(db, task.module_id) };
}

// Claims one card for the harness. The caller's `projects` list is the only scope.
export async function claimWork(context, { holder, projects, serial, leaseMinutes }) {
    const { database: db, now } = context;
    const args = {
        holder, now, serial, leaseMinutes,
        projects: JSON.stringify(projects),
        epoch: newId(),
        expiresAt: new Date(Date.parse(now) + leaseMinutes * 60_000).toISOString(),
    };
    await touch(db, now);
    await db.batch([closePauses(db, now), setHarnessState(db, "running")]);
    for (let round = 0; round < MAX_ROUNDS; round++) {
        args.epoch = newId();
        const claimed = await claimQueued(db, args);
        if (claimed) return claimResponse(db, claimed);
        if (!serial || !await pickTodo(context, args)) return null;
    }
    return null;
}
