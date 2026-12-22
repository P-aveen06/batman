// Pure: module status and dependency checks, computed from subtasks and never stored.
import { card } from "./task-view.js";

function groupTasks(taskRows) {
    const groups = new Map();
    for (const row of taskRows) {
        if (!groups.has(row.module_id)) groups.set(row.module_id, []);
        groups.get(row.module_id).push(row);
    }
    return groups;
}

function summarize(tasks) {
    const merged = tasks.filter((task) => task.merged_at !== null).length;
    return { merged, total: tasks.length, done: tasks.length > 0 && merged === tasks.length };
}

function statusOf(tasks, done, waitingFor) {
    if (done) return "done";
    if (tasks.some((task) => task.run_status === "needs_you")) return "needs_you";
    if (tasks.some((task) => task.column !== "todo")) return "in_progress";
    return waitingFor.length > 0 ? "waiting" : "todo";
}

export function moduleViews(moduleRows, taskRows) {
    const groups = groupTasks(taskRows);
    const byKey = new Map(moduleRows.map((module) => [module.key, module]));
    const sums = new Map(moduleRows.map((module) => [module.id, summarize(groups.get(module.id) ?? [])]));
    return moduleRows.map((module) => {
        const tasks = groups.get(module.id) ?? [];
        const depends_on = JSON.parse(module.depends_on);
        const waiting_for = depends_on
            .map((key) => byKey.get(key))
            .filter((dependency) => dependency && !sums.get(dependency.id).done)
            .map(({ key, title }) => ({ key, title }));
        const { merged, total } = sums.get(module.id);
        return {
            id: module.id,
            project_id: module.project_id,
            key: module.key,
            title: module.title,
            goal: module.goal,
            acceptance_criteria: JSON.parse(module.acceptance_criteria),
            position: module.position,
            depends_on,
            autopilot: Boolean(module.autopilot),
            created_at: module.created_at,
            updated_at: module.updated_at,
            status: statusOf(tasks, sums.get(module.id).done, waiting_for),
            waiting_for,
            merged,
            total,
            tasks: tasks.map(card),
        };
    });
}

// `graph` maps each module key to its depends_on keys, with the new value already in place for `key`.
export function dependencyError(graph, key, depends) {
    for (const dependency of depends) {
        if (dependency === key) return `depends_on cannot include ${key}`;
        if (!graph.has(dependency)) return `Unknown depends_on key ${dependency}`;
    }
    const seen = new Set();
    const pending = [...depends];
    while (pending.length > 0) {
        const current = pending.pop();
        if (current === key) return `depends_on makes a cycle through ${key}`;
        if (!seen.has(current)) {
            seen.add(current);
            pending.push(...(graph.get(current) ?? []));
        }
    }
    return null;
}
