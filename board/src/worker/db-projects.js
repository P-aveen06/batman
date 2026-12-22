import { OPEN_CARD_SQL } from "./rules.js";

const COUNT_COLUMNS = `
    COALESCE(module_counts.modules_count, 0) AS modules_count,
    COALESCE(module_counts.modules_done, 0) AS modules_done,
    COALESCE(task_counts.tasks_count, 0) AS tasks_count,
    COALESCE(task_counts.merged_count, 0) AS merged_count,
    COALESCE(task_counts.todo_count, 0) AS todo_count,
    COALESCE(task_counts.active_count, 0) AS active_count,
    COALESCE(task_counts.needs_you_count, 0) AS needs_you_count,
    COALESCE(task_counts.open_count, 0) AS open_count,
    COALESCE(task_counts.autopilot_count, 0) AS autopilot_count`;

// One grouped pass over tasks and one over modules, shared by every project. A single project reads only its own rows.
const countJoins = (scoped) => `
    LEFT JOIN (
        SELECT project_id, COUNT(*) AS tasks_count, SUM(merged_at IS NOT NULL) AS merged_count,
            SUM("column" = 'todo') AS todo_count,
            SUM("column" IN ('build', 'validation', 'in_pr') AND run_status IN ('queued', 'running')) AS active_count,
            SUM(run_status = 'needs_you') AS needs_you_count,
            SUM(${OPEN_CARD_SQL}) AS open_count,
            SUM(${OPEN_CARD_SQL} AND autopilot = 1) AS autopilot_count
        FROM tasks ${scoped ? "WHERE project_id = ?1" : ""} GROUP BY project_id
    ) AS task_counts ON task_counts.project_id = project.id
    LEFT JOIN (
        SELECT module.project_id, COUNT(*) AS modules_count, SUM(NOT EXISTS (
            SELECT 1 FROM tasks AS task WHERE task.module_id = module.id AND task.merged_at IS NULL)) AS modules_done
        FROM modules AS module ${scoped ? "WHERE module.project_id = ?1" : ""} GROUP BY module.project_id
    ) AS module_counts ON module_counts.project_id = project.id`;

export function projectView(row) {
    const gate = (value) => (value ? JSON.parse(value) : null);
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        repo: row.repo,
        base_branch: row.base_branch,
        integration_branch: row.integration_branch,
        sonar_project_key: row.sonar_project_key,
        state: row.state,
        state_changed_at: row.state_changed_at,
        source: row.source,
        gates: { integration: gate(row.integration_gate), main: gate(row.main_gate) },
        counts: {
            modules: row.modules_count,
            modules_done: row.modules_done,
            tasks: row.tasks_count,
            merged: row.merged_count,
            todo: row.todo_count,
            active: row.active_count,
            needs_you: row.needs_you_count,
            open: row.open_count,
            autopilot: row.autopilot_count,
        },
    };
}

export async function listProjects(db) {
    const { results } = await db.prepare(`
        SELECT project.*, ${COUNT_COLUMNS} FROM projects AS project ${countJoins(false)} ORDER BY project.position
    `).all();
    return results.map(projectView);
}

export async function getProject(db, id) {
    const row = await db.prepare(`
        SELECT project.*, ${COUNT_COLUMNS} FROM projects AS project ${countJoins(true)} WHERE project.id = ?1
    `).bind(id).first();
    return row ? projectView(row) : null;
}

// Returns true when this call created the project; a repeated id changes nothing.
export async function createProject(db, input, now) {
    const result = await db.prepare(`
        INSERT INTO projects (id, name, description, repo, base_branch, integration_branch, sonar_project_key,
            position, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, (SELECT COALESCE(MAX(position), 0) + 1 FROM projects), ?8)
        ON CONFLICT (id) DO NOTHING
    `).bind(input.id, input.name, input.description ?? "", input.repo, input.base_branch ?? "main",
        input.integration_branch ?? "agent/integration", input.sonar_project_key ?? null, now).run();
    return result.meta.changes === 1;
}

export async function patchProject(db, id, input, now) {
    const sonarSet = Object.hasOwn(input, "sonar_project_key");
    const row = await db.prepare(`
        UPDATE projects SET name = COALESCE(?1, name), description = COALESCE(?2, description),
            sonar_project_key = CASE WHEN ?3 = 1 THEN ?4 ELSE sonar_project_key END,
            state_changed_at = CASE WHEN ?5 IS NOT NULL AND ?5 <> state THEN ?6 ELSE state_changed_at END,
            state = COALESCE(?5, state)
        WHERE id = ?7
        RETURNING id
    `).bind(input.name ?? null, input.description ?? null, Number(sonarSet), input.sonar_project_key ?? null,
        input.state ?? null, now, id).first();
    return row ? getProject(db, row.id) : null;
}

const GATE_COLUMNS = { integration: "integration_gate", main: "main_gate" };

// The latest check wins: an older result never replaces a newer stored one.
export async function saveGate(db, id, target, gate) {
    const column = GATE_COLUMNS[target];
    await db.prepare(`
        UPDATE projects SET ${column} = ?1
        WHERE id = ?2 AND (${column} IS NULL OR json_extract(${column}, '$.checked_at') <= ?3)
    `).bind(JSON.stringify(gate), id, gate.checked_at).run();
    return getProject(db, id);
}

export const projectExists = (db, id) => db.prepare("SELECT id FROM projects WHERE id = ?").bind(id).first();

export const projectRef = (db, id) => db.prepare(`
    SELECT id, name, repo, base_branch, integration_branch, sonar_project_key FROM projects WHERE id = ?
`).bind(id).first();
