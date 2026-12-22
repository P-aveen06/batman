import { statusLabel, waitText } from "./format.js";
import { blockerView } from "./blockers.js";

export const MERGED_LIMIT = 10;

export const columns = [
    { key: "todo", title: "To Do", caption: "Waits its turn" },
    { key: "build", title: "Build", caption: "Plans and writes the code", tools: ["Tirion CLI", "Omega Agent"] },
    {
        key: "validation",
        title: "Code Validation",
        caption: "Runs tests and the Sonar gate",
        tools: ["Sonar", "Omega Agent"],
        emptyMessage: "Nothing is being checked right now.",
    },
    { key: "in_pr", title: "In PR", caption: "Merges into the integration branch" },
    { key: "on_hold", title: "On Hold", caption: "Put on hold, or out of tries" },
];

const kindByLabel = {
    "Needs you": "you",
    Merged: "ok",
    "Checks passed": "ok",
    Building: "run",
    "Writing the code": "run",
    "Being checked": "run",
    Merging: "pr",
};

export function chipKindFor(text) {
    return kindByLabel[text] ?? "wait";
}

const chip = (text) => ({ kind: chipKindFor(text), text });

// Cards for the kanban package: `status` is the column key it groups by.
export function toBoardCards(taskColumns = {}) {
    return columns.flatMap(({ key }) => (taskColumns[key] ?? [])
        .toSorted((a, b) => a.position - b.position)
        .map((task) => ({ ...task, column: key, status: key })));
}

export function placeCard(cards, card, index) {
    const rest = cards.filter(({ id }) => id !== card.id);
    const destination = rest.filter(({ status }) => status === card.status);
    destination.splice(index ?? destination.length, 0, card);
    return [...rest.filter(({ status }) => status !== card.status), ...destination];
}

// Puts a card the server just returned where the server says it belongs.
export function applySavedCard(cards, task) {
    const previous = cards.find(({ id }) => id === task.id) ?? {};
    const column = task.column ?? previous.status;
    const card = { ...previous, ...task, column, status: column };
    const index = typeof task.position === "number" ? task.position - 1 : undefined;
    return placeCard(cards, card, index);
}

// Flattens the { todo, build, … } object from getTasks into one list.
export function flattenTasks(taskColumns) {
    return Object.values(taskColumns ?? {}).flat();
}

export function groupByModule(tasks) {
    const groups = new Map();
    for (const task of tasks) {
        if (!task.module_id) continue;
        groups.set(task.module_id, [...(groups.get(task.module_id) ?? []), task]);
    }
    return groups;
}

export function withTasks(module, tasks) {
    return { ...module, tasks: tasks.toSorted((a, b) => (a.module_position ?? 0) - (b.module_position ?? 0)) };
}

export function nextTaskId(status, projectId) {
    const next = status?.next;
    return next && next.project_id === projectId ? next.task_id : null;
}

export function orderModules(modules) {
    return modules.toSorted((a, b) => a.position - b.position);
}

export function httpsUrl(url) {
    return /^https?:\/\//i.test(url ?? "") ? url : null;
}

export function typeLabel(type) {
    const labels = { feature: "Feature", bug: "Bug", chore: "Chore" };
    return labels[type] ?? null;
}

export function waitingText(module) {
    const titles = (module.waiting_for ?? []).map(({ title }) => title);
    return titles.length ? `Waits for ${titles.join(", ")}` : "Waits for an earlier module";
}

export function moduleChip(module) {
    const views = {
        done: { kind: "ok", text: "All merged" },
        needs_you: { kind: "you", text: "Needs you" },
        in_progress: { kind: "run", text: "In progress" },
        waiting: { kind: "wait", text: waitingText(module) },
    };
    return views[module.status] ?? { kind: "wait", text: "To do" };
}

export function defaultOpen(module) {
    return module.status === "needs_you" || module.status === "in_progress";
}

// Label for one subtask. The text comes from format.js so modules and the board agree.
export function subtaskRows(module, nextId) {
    const tasks = module.tasks ?? [];
    return tasks.map((task) => ({
        task,
        label: chip(statusLabel(task, module, nextId)),
    }));
}

export function progressKinds(rows) {
    return rows.map(({ label }) => label.kind);
}

function pausedText(task) {
    const reason = waitText(task.wait_code);
    return reason ? `Paused: ${reason}` : "Paused";
}

export function boardChip(task, module, nextId) {
    if (task.run_status === "needs_you") return chip("Needs you");
    if (task.column === "build" && task.run_status === "running") return chip("Writing the code");
    if (task.column === "build" && task.run_status === "paused") return chip(pausedText(task));
    const onNext = task.id === nextId;
    if (task.column === "todo" && !onNext && module?.status === "waiting") {
        return chip(waitingText(module));
    }
    const text = statusLabel(task, module, nextId);
    return text === "To Do" ? null : chip(text);
}

export function cardPath(task, module) {
    if (!module) return "Single subtask";
    const position = task.module_position;
    if (typeof position !== "number") return module.title;
    const total = typeof module.total === "number" ? ` of ${module.total}` : "";
    return `${module.title}, ${position}${total}`;
}

export function tryText(task) {
    if (typeof task.attempt !== "number" || task.attempt <= 0) return null;
    const limit = typeof task.retry_limit === "number" ? ` of ${task.retry_limit}` : "";
    return `Try ${task.attempt}${limit}`;
}

export function describeCard(task, module, nextId) {
    return {
        path: cardPath(task, module),
        chip: boardChip(task, module, nextId),
        reason: task.run_status === "needs_you" ? blockerView(task).why : null,
        tryText: tryText(task),
        prUrl: httpsUrl(task.pr_url),
    };
}

// Card info for every card, keyed by id, with each module's own subtasks attached.
export function describeCards(cards, modules, nextId) {
    const moduleById = new Map(modules.map((module) => [module.id, module]));
    const byModule = groupByModule(cards);
    return new Map(cards.map((task) => {
        const module = moduleById.get(task.module_id);
        const view = module ? withTasks(module, byModule.get(module.id) ?? []) : null;
        return [task.id, describeCard(task, view, nextId)];
    }));
}

export function matchesFilter(card, { query = "", moduleId = "all", needsYouOnly = false }) {
    if (needsYouOnly && card.run_status !== "needs_you") return false;
    if (moduleId !== "all" && card.module_id !== moduleId) return false;
    const term = query.trim().toLowerCase();
    if (!term) return true;
    const text = `${card.title ?? ""} ${card.blocker?.detail ?? ""} ${card.needs_you_reason ?? ""}`.toLowerCase();
    return text.includes(term);
}

// In PR shows the newest merged cards only; open pull requests always show.
export function capMerged(cards, limit = MERGED_LIMIT) {
    const merged = cards
        .filter((card) => card.column === "in_pr" && card.merged_at)
        .toSorted((a, b) => (a.merged_at < b.merged_at ? 1 : -1));
    const shown = new Set(merged.slice(0, limit).map(({ id }) => id));
    const visible = cards.filter((card) => !(card.column === "in_pr" && card.merged_at) || shown.has(card.id));
    return { visible, hidden: merged.length - shown.size };
}

export function countByColumn(cards) {
    const counts = Object.fromEntries(columns.map(({ key }) => [key, 0]));
    for (const card of cards) counts[card.column] = (counts[card.column] ?? 0) + 1;
    return counts;
}

export function countNeedsYou(cards) {
    return cards.filter((card) => card.run_status === "needs_you").length;
}

export function errorHint(message) {
    if (message.startsWith("Cannot move from On Hold")) {
        return "Move it back to where it was held from to resume, or drop it in To Do to start over.";
    }
    if (message.includes("job is not done")) {
        return "Wait for the current job to finish, or move the card to On Hold to pause it.";
    }
    if (message === "Cannot move a running task to To Do") {
        return "Move it to On Hold first to pause the running job.";
    }
    if (message.startsWith("Cannot move from ")) {
        return "Cards advance one stage at a time: To Do → Build → Code Validation → In PR.";
    }
    if (message.includes("runs used today")) {
        return "Your daily run limit resets at midnight IST.";
    }
    return null;
}
