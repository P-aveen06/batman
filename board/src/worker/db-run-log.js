import { buildRunLog } from "./run-log.js";
import { sessionsForRunLog } from "./db-sessions.js";
import { readHarness } from "./db-spans.js";

// The spans that began before `until`; one that ended after it is cut there. An open span stays open.
function endedBy(spans, until) {
    if (!until) return spans;
    return spans.filter((span) => span.started_at < until)
        .map((span) => (!span.ended_at || span.ended_at <= until ? span : { ...span, ended_at: until, outcome: null }));
}

// Work spans are scoped to the project; pauses belong to the whole harness and are never scoped.
// With `to`, the log is the one a reader would have seen at that time: later spans and merges are left out.
export async function loadRunLog(db, { now, from, to, project, leaseMinutes }) {
    const scope = project ?? null;
    const until = to && to < now ? to : null;
    const [works, pauses, leases, tasks, projects, harness, needs] = await db.batch([
        db.prepare(`
            SELECT * FROM run_spans WHERE kind = 'work' AND (?1 IS NULL OR project_id = ?1)
                AND (?2 IS NULL OR ended_at IS NULL OR ended_at >= ?2)
            ORDER BY started_at
        `).bind(scope, from),
        db.prepare(`
            SELECT * FROM run_spans WHERE kind = 'pause' AND (?1 IS NULL OR ended_at IS NULL OR ended_at >= ?1)
            ORDER BY started_at
        `).bind(from),
        db.prepare("SELECT epoch_id, expires_at FROM leases"),
        db.prepare(`
            SELECT task.id, task.title, task.project_id, task.merged_at, task.attempt, task."column" AS "column",
                task.run_status, module.title AS module_title
            FROM tasks AS task LEFT JOIN modules AS module ON module.id = task.module_id
            WHERE task.id IN (SELECT task_id FROM run_spans WHERE kind = 'work' AND (?1 IS NULL OR project_id = ?1))
                OR (task.merged_at IS NOT NULL AND (?1 IS NULL OR task.project_id = ?1))
        `).bind(scope),
        db.prepare(`
            SELECT id, name, state, state_changed_at FROM projects WHERE (?1 IS NULL OR id = ?1) ORDER BY position
        `).bind(scope),
        db.prepare("SELECT last_seen_at, resume_at FROM harness_status WHERE id = 1"),
        db.prepare(`
            SELECT COUNT(*) AS count FROM tasks WHERE run_status = 'needs_you' AND (?1 IS NULL OR project_id = ?1)
        `).bind(scope),
    ]);
    const taskMap = new Map(tasks.results.map((task) => [task.id, task]));
    const lastSeenAt = (await readHarness(db))?.last_seen_at ?? harness.results[0]?.last_seen_at ?? null;
    return buildRunLog({
        now: until ?? now,
        from: from ?? null,
        spans: endedBy(works.results, until),
        allPauses: endedBy(pauses.results, until),
        leases: leases.results,
        leaseMinutes,
        lastSeenAt,
        tasks: taskMap,
        projects: projects.results,
        needsYou: needs.results[0].count,
        sessions: await sessionsForRunLog(db, { projectId: scope, from: from ?? null, to: until }),
    });
}
