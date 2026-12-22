import { insertTask, createdEvent, newId } from "./db.js";
import { dependencyError, moduleViews } from "./module-view.js";
import { normalizeCriteria } from "./validate.js";

export async function projectModules(db, projectId) {
    const [modules, tasks] = await db.batch([
        db.prepare("SELECT * FROM modules WHERE project_id = ? ORDER BY position").bind(projectId),
        db.prepare("SELECT * FROM tasks WHERE project_id = ? AND module_id IS NOT NULL ORDER BY module_position")
            .bind(projectId),
    ]);
    return moduleViews(modules.results, tasks.results);
}

export async function moduleById(db, id) {
    const row = await db.prepare("SELECT project_id FROM modules WHERE id = ?").bind(id).first();
    if (!row) return null;
    return (await projectModules(db, row.project_id)).find((module) => module.id === id) ?? null;
}

export async function moduleByKey(db, projectId, key) {
    return (await projectModules(db, projectId)).find((module) => module.key === key) ?? null;
}

export async function dependencyGraph(db, projectId) {
    const { results } = await db.prepare("SELECT key, depends_on FROM modules WHERE project_id = ?")
        .bind(projectId).all();
    return new Map(results.map(({ key, depends_on }) => [key, JSON.parse(depends_on)]));
}

// One batch: the module row, then its subtasks and their events. If the module key already exists the
// module insert does nothing, and the subtask statements do nothing too.
export async function createModule(db, projectId, input, now) {
    const id = newId();
    const dependsOn = input.depends_on ?? [];
    const batch = [db.prepare(`
        INSERT INTO modules (id, project_id, key, title, goal, acceptance_criteria, depends_on, autopilot,
            position, created_at, updated_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, (SELECT COALESCE(MAX(position), 0) + 1 FROM modules WHERE project_id = ?2), ?9, ?9
        WHERE true
        ON CONFLICT (project_id, key) DO NOTHING
    `).bind(id, projectId, input.key, input.title, input.goal ?? "", JSON.stringify(normalizeCriteria(input.acceptance_criteria)),
        JSON.stringify(dependsOn), Number(input.autopilot ?? true), now)];
    const autopilot = input.autopilot ?? true;
    input.tasks.forEach((subtask, index) => {
        const taskId = newId();
        batch.push(insertTask(db, taskId, {
            ...subtask, project_id: projectId, module_id: id, module_position: index + 1, autopilot,
        }, now));
        batch.push(createdEvent(db, taskId, now, "paveen"));
    });
    const [inserted] = await db.batch(batch);
    return inserted.meta.changes === 1 ? id : null;
}

export async function appendSubtasks(db, module, tasks, now) {
    const { next } = await db.prepare(`
        SELECT COALESCE(MAX(module_position), 0) AS next FROM tasks WHERE module_id = ?
    `).bind(module.id).first();
    const batch = [];
    tasks.forEach((subtask, index) => {
        const taskId = newId();
        batch.push(insertTask(db, taskId, {
            ...subtask, project_id: module.project_id, module_id: module.id, module_position: next + index + 1,
            autopilot: module.autopilot,
        }, now));
        batch.push(createdEvent(db, taskId, now, "paveen"));
    });
    await db.batch(batch);
}

// Checks depends_on against the project's modules before any write.
export async function checkDependencies(db, projectId, key, dependsOn) {
    const graph = await dependencyGraph(db, projectId);
    graph.set(key, dependsOn);
    return dependencyError(graph, key, dependsOn);
}

export async function patchModule(db, module, input, now) {
    const batch = [db.prepare(`
        UPDATE modules SET title = COALESCE(?1, title), goal = COALESCE(?2, goal),
            acceptance_criteria = COALESCE(?3, acceptance_criteria), depends_on = COALESCE(?4, depends_on),
            autopilot = COALESCE(?5, autopilot), updated_at = ?6
        WHERE id = ?7
    `).bind(input.title ?? null, input.goal ?? null, input.acceptance_criteria === undefined
        ? null : JSON.stringify(normalizeCriteria(input.acceptance_criteria)), input.depends_on === undefined
        ? null : JSON.stringify(input.depends_on), input.autopilot === undefined ? null : Number(input.autopilot),
    now, module.id)];
    if (input.autopilot !== undefined) {
        batch.push(db.prepare(`
            UPDATE tasks SET autopilot = ?1, updated_at = ?2 WHERE module_id = ?3 AND "column" = 'todo'
        `).bind(Number(input.autopilot), now, module.id));
    }
    await db.batch(batch);
}
