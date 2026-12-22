// Pure helpers for the New module and New subtask forms. Nothing here touches the DOM or the network.
// buildModuleBody() is the single source for both the "Show API request" preview and the POST body.

export const MAX_SUBTASKS = 50;
export const MAX_CRITERIA = 20;
export const MAX_TITLE = 200;
export const MAX_CRITERION = 500;
export const MAX_KEY = 60;

export const SUBTASK_TYPES = [
    { value: "feature", label: "Feature" },
    { value: "bug", label: "Bug" },
    { value: "chore", label: "Chore" },
];

export function emptySubtask(title = "") {
    return { title, type: "feature", description: "", criteria: [], out_of_scope: "" };
}

export function emptyDraft(project = null) {
    return {
        project,
        title: "",
        keyOverride: null,
        goal: "",
        depends_on: [],
        criteria: [],
        autopilot: true,
        tasks: [],
    };
}

export function slugify(text) {
    const words = String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").split("-").filter(Boolean);
    return words.join("-").slice(0, MAX_KEY).replace(/-$/, "");
}

const BULLET = /^\s*(?:[-*\u2022]|\d+[.)])\s*/;

// Pasted lists: one subtask per line, bullets and numbers removed, blank lines dropped.
export function splitLines(text) {
    return text
        .split(/\r?\n/)
        .map((line) => line.replace(BULLET, "").trim())
        .filter(Boolean);
}

export function cleanList(values) {
    return values.map((value) => value.trim()).filter(Boolean);
}

export function moduleKey(draft) {
    return (draft.keyOverride ?? slugify(draft.title)).trim();
}

export function buildSubtask(subtask) {
    const body = {
        title: subtask.title.trim(),
        type: subtask.type,
        acceptance_criteria: cleanList(subtask.criteria),
    };
    if (subtask.description.trim()) body.description = subtask.description.trim();
    if (subtask.out_of_scope.trim()) body.out_of_scope = subtask.out_of_scope.trim();
    return body;
}

// The subtasks that will be sent: blank titles are left out, as in the preview count.
export function sendableSubtasks(draft) {
    return draft.tasks.filter((subtask) => subtask.title.trim());
}

export function buildModuleBody(draft) {
    const body = {
        key: moduleKey(draft),
        title: draft.title.trim(),
        autopilot: draft.autopilot,
        acceptance_criteria: cleanList(draft.criteria),
        tasks: sendableSubtasks(draft).map(buildSubtask),
    };
    if (draft.goal.trim()) body.goal = draft.goal.trim();
    if (draft.depends_on.length) body.depends_on = [...draft.depends_on];
    return body;
}

export function buildTaskBody(project, subtask, autopilot) {
    return { ...buildSubtask(subtask), project_id: project, autopilot };
}

export function taskProblems(project, subtask) {
    const problems = [];
    if (!project) problems.push("Choose a project.");
    if (!subtask.title.trim()) problems.push("Name the subtask.");
    return [...problems, ...subtaskProblems([subtask])];
}

function subtaskProblems(subtasks) {
    const problems = [];
    subtasks.forEach((subtask, index) => {
        const label = `Subtask ${index + 1}`;
        if (subtask.title.trim().length > MAX_TITLE) problems.push(`${label}: the title is longer than ${MAX_TITLE} characters.`);
        if (cleanList(subtask.criteria).length > MAX_CRITERIA) problems.push(`${label}: at most ${MAX_CRITERIA} criteria.`);
        if (subtask.criteria.some((text) => text.trim().length > MAX_CRITERION)) problems.push(`${label}: a criterion is longer than ${MAX_CRITERION} characters.`);
    });
    return problems;
}

// Reasons the form cannot be sent yet. An empty list means the request can be made.
export function draftProblems(draft) {
    const body = buildModuleBody(draft);
    const problems = [];
    if (!draft.project) problems.push("Choose a project.");
    if (!body.title) problems.push("Name the module.");
    if (body.title && !body.key) problems.push("The key from the title is empty. Type a key in Show API request.");
    if (body.tasks.length < 1) problems.push("Add at least one subtask.");
    if (body.tasks.length > MAX_SUBTASKS) problems.push(`A module takes up to ${MAX_SUBTASKS} subtasks.`);
    if (cleanList(draft.criteria).length > MAX_CRITERIA) problems.push(`At most ${MAX_CRITERIA} module-wide criteria.`);
    return [...problems, ...subtaskProblems(sendableSubtasks(draft))];
}

export function subtaskButtonLabel(count) {
    return `Add module with ${count} ${count === 1 ? "subtask" : "subtasks"}`;
}

export function requestPreview(draft) {
    const body = buildModuleBody(draft);
    const project = encodeURIComponent(draft.project ?? "project-id");
    return `POST /api/projects/${project}/modules\nAuthorization: Bearer <your key>\n\n${JSON.stringify(body, null, 2)}`;
}

// Immutable list edits. Subtasks and criteria both use these.
export function updateAt(list, index, patch) {
    return list.map((item, position) => (position === index ? { ...item, ...patch } : item));
}

export function replaceAt(list, index, value) {
    return list.map((item, position) => (position === index ? value : item));
}

export function insertAt(list, index, items) {
    return [...list.slice(0, index), ...items, ...list.slice(index)];
}

export function removeAt(list, index) {
    return list.filter((_, position) => position !== index);
}

export function moveItem(list, index, delta) {
    const target = index + delta;
    if (target < 0 || target >= list.length) return list;
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

export function toggleValue(values, value) {
    return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export function criteriaCountLabel(count) {
    if (!count) return "Add criteria";
    return `${count} ${count === 1 ? "criterion" : "criteria"}`;
}
