import {
    createProject, getProject, listProjects, patchProject, projectRef,
} from "../db-projects.js";
import {
    appendSubtasks, checkDependencies, createModule, moduleById, moduleByKey, patchModule, projectModules,
} from "../db-modules.js";
import { findTaskByKey } from "../db.js";
import { hasUnknownTasks, setAutopilot } from "../db-autopilot.js";
import { HttpError, conflict, isUniqueError, json, nonBlank, notFound, optional, readInput } from "../http.js";
import {
    boundedText, criteriaList, limited, optionalFlag, optionalNullable, oneOf, repo, slug, subtasks, taskCount,
} from "../validate.js";

const keyList = (value) => Array.isArray(value) && value.every(slug(60));

async function requireProject(database, id) {
    if (!await projectRef(database, id)) throw notFound("Project not found");
}

async function listAll({ database }) {
    return json(await listProjects(database));
}

async function createOne({ database, request, now }) {
    const input = await readInput(request, {
        id: slug(40),
        name: boundedText(200),
        repo,
        description: optional(limited(8000)),
        base_branch: optional(boundedText(200)),
        integration_branch: optional(boundedText(200)),
        sonar_project_key: optional(optionalNullable(boundedText(200))),
    });
    const created = await createProject(database, input, now);
    return json(await getProject(database, input.id), created ? 201 : 200);
}

async function patchOne({ database, request, now }, id) {
    const input = await readInput(request, {
        name: optional(boundedText(200)),
        description: optional(limited(8000)),
        sonar_project_key: optional(optionalNullable(boundedText(200))),
        state: optional(oneOf(["running", "paused"])),
    });
    const project = await patchProject(database, id, input, now);
    if (!project) throw notFound("Project not found");
    return json(project);
}

const actor = "paveen";
const taskIdList = (value) => Array.isArray(value) && value.length >= 1 && value.length <= 500 &&
    value.every(nonBlank) && new Set(value).size === value.length;

// Whole project, or only the listed cards. Answers how many open cards really changed.
async function autopilotOf({ database, request, now }, id) {
    const { autopilot, task_ids: taskIds } = await readInput(request, {
        autopilot: (value) => typeof value === "boolean",
        task_ids: optional(taskIdList),
    });
    await requireProject(database, id);
    if (taskIds && await hasUnknownTasks(database, id, taskIds)) throw new HttpError(400, "Unknown subtask");
    const changed = await setAutopilot(database, id, { autopilot, taskIds: taskIds ?? null }, now, actor);
    return json({ changed });
}

async function modulesOf({ database }, id) {
    await requireProject(database, id);
    return json(await projectModules(database, id));
}

const MODULE_FIELDS = {
    key: slug(60),
    title: boundedText(200),
    goal: optional(limited(8000)),
    depends_on: optional(keyList),
    acceptance_criteria: optional(criteriaList),
    autopilot: optional(optionalFlag),
    tasks: taskCount,
};

// Keys already taken by other cards of the project; a module's own subtasks cannot reuse them either.
async function checkSubtaskKeys(database, projectId, tasks) {
    const keys = tasks.map((task) => task.key).filter(Boolean);
    if (new Set(keys).size !== keys.length) throw new HttpError(400, "Invalid tasks");
    for (const key of keys) {
        if (await findTaskByKey(database, projectId, key)) throw conflict(`Subtask key ${key} is already used`);
    }
}

// The module and its subtasks go in one batch: all or nothing. A repeated key returns the module that exists.
async function createModuleRoute({ database, request, now }, id) {
    const input = await readInput(request, MODULE_FIELDS);
    await requireProject(database, id);
    const existing = await moduleByKey(database, id, input.key);
    if (existing) return json(existing);
    const tasks = subtasks(input.tasks);
    const dependsOn = input.depends_on ?? [];
    const problem = await checkDependencies(database, id, input.key, dependsOn);
    if (problem) throw new HttpError(400, problem);
    await checkSubtaskKeys(database, id, tasks);
    try {
        const created = await createModule(database, id, { ...input, tasks }, now);
        if (created) return json(await moduleById(database, created), 201);
    } catch (error) {
        if (!isUniqueError(error)) throw error;
    }
    return json(await moduleByKey(database, id, input.key));
}

async function addTasks({ database, request, now }, id) {
    const { tasks } = await readInput(request, { tasks: taskCount });
    const module = await moduleById(database, id);
    if (!module) throw notFound("Module not found");
    const checked = subtasks(tasks);
    await checkSubtaskKeys(database, module.project_id, checked);
    await appendSubtasks(database, module, checked, now);
    return json(await moduleById(database, id), 201);
}

async function patchModuleRoute({ database, request, now }, id) {
    const input = await readInput(request, {
        title: optional(boundedText(200)),
        goal: optional(limited(8000)),
        acceptance_criteria: optional(criteriaList),
        depends_on: optional(keyList),
        autopilot: optional(optionalFlag),
    });
    const module = await moduleById(database, id);
    if (!module) throw notFound("Module not found");
    if (input.depends_on !== undefined) {
        const problem = await checkDependencies(database, module.project_id, module.key, input.depends_on);
        if (problem) throw new HttpError(400, problem);
    }
    await patchModule(database, module, input, now);
    return json(await moduleById(database, id));
}

export const projectRoutes = [
    ["GET", /^\/api\/projects$/, listAll],
    ["POST", /^\/api\/projects$/, createOne],
    ["PATCH", /^\/api\/projects\/([^/]+)$/, patchOne],
    ["POST", /^\/api\/projects\/([^/]+)\/autopilot$/, autopilotOf],
    ["GET", /^\/api\/projects\/([^/]+)\/modules$/, modulesOf],
    ["POST", /^\/api\/projects\/([^/]+)\/modules$/, createModuleRoute],
    ["POST", /^\/api\/modules\/([^/]+)\/tasks$/, addTasks],
    ["PATCH", /^\/api\/modules\/([^/]+)$/, patchModuleRoute],
];

