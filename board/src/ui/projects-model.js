import { blockerView } from "./blockers.js";
import { plural } from "./format.js";

const allTasks = (lists) => Object.values(lists ?? {}).flat();

// Places a subtask as "Project, Module, subtask n of total" from the loaded lists.
function taskPlace(task, projectName, moduleById) {
    const module = task.module_id ? moduleById.get(task.module_id) : null;
    if (!module) return projectName;
    const position = task.module_position ?? null;
    const subtask = position && module.total ? `subtask ${position} of ${module.total}` : null;
    return [projectName, module.title, subtask].filter(Boolean).join(", ");
}

// Subtasks in needs-you state, with the text the blocker view gives them.
export function needsYouItems(lists, modules, projects) {
    const projectById = new Map((projects ?? []).map((project) => [project.id, project]));
    const moduleById = new Map((modules ?? []).map((module) => [module.id, module]));
    return allTasks(lists)
        .filter((task) => task.run_status === "needs_you")
        .map((task) => {
            const view = blockerView(task);
            const projectName = projectById.get(task.project_id)?.name ?? task.project_id;
            return {
                id: task.id,
                title: view.title,
                why: view.why,
                place: taskPlace(task, projectName, moduleById),
                action: task.blocker?.code === "question" ? "Answer" : "See what to do",
            };
        });
}

function needsYouText(count) {
    if (count === 0) return "";
    const verb = count === 1 ? "needs" : "need";
    return `, ${plural(count, "subtask")} ${verb} you`;
}

export function projectStateLine(project) {
    const { counts } = project;
    const needs = needsYouText(counts.needs_you);
    if (project.state === "paused") return `Off, ${plural(counts.todo, "subtask")} in To Do${needs}`;
    if (counts.active > 0) return `${counts.active} in progress${needs}`;
    if (counts.todo > 0) return `On, ${plural(counts.todo, "subtask")} in To Do${needs}`;
    return `On, nothing in To Do${needs}`;
}

export function moduleSegments(project) {
    const done = project.counts.modules_done;
    const total = project.counts.modules;
    return Array.from({ length: total }, (_, index) => (index < done ? "ok" : "wait"));
}

export const isProjectOn = (project) => project.state === "running";

