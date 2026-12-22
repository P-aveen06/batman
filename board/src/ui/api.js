const KEY_STORAGE = "batman-board-key";

export function getBoardKey() {
    try {
        return window.localStorage.getItem(KEY_STORAGE) ?? "";
    } catch {
        return "";
    }
}

export function setBoardKey(value) {
    const key = String(value ?? "").trim();
    try {
        if (key) window.localStorage.setItem(KEY_STORAGE, key);
        else window.localStorage.removeItem(KEY_STORAGE);
    } catch {
        // Storage can be blocked; the key then lasts for this page only, which is not kept.
    }
}

async function request(path, { method = "GET", body, write = false } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const key = write ? getBoardKey() : "";
    if (key) headers.Authorization = `Bearer ${key}`;
    const response = await fetch(`/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
        const payload = await response.json().catch(() => null);
        const failure = new Error(payload?.error ?? `Request failed (${response.status})`);
        failure.status = response.status;
        if (write && response.status === 401) window.dispatchEvent(new Event("batman:key-needed"));
        throw failure;
    }
    if (response.status === 204) return null;
    return response.json();
}

const get = (path) => request(path);
const write = (path, method, body) => request(path, { method, body, write: true });
const taskPath = (id) => `/tasks/${encodeURIComponent(id)}`;
const projectPath = (id) => `/projects/${encodeURIComponent(id)}`;
const modulePath = (id) => `/modules/${encodeURIComponent(id)}`;

export const getProjects = () => get("/projects");
export const updateProject = (id, patch) => write(projectPath(id), "PATCH", patch);
export const getModules = (projectId) => get(`${projectPath(projectId)}/modules`);
export const createModule = (projectId, body) => write(`${projectPath(projectId)}/modules`, "POST", body);
export const updateModule = (id, patch) => write(modulePath(id), "PATCH", patch);
export const addSubtasks = (moduleId, tasks) => write(`${modulePath(moduleId)}/tasks`, "POST", { tasks });
export const getTasks = (projectId) => get(projectId ? `/tasks?project=${encodeURIComponent(projectId)}` : "/tasks");
export const getTask = (id) => get(taskPath(id));
export const createTask = (body) => write("/tasks", "POST", body);
export const updateTask = (id, patch) => write(taskPath(id), "PATCH", patch);
export const setAutopilot = (projectId, autopilot, taskIds) => write(`${projectPath(projectId)}/autopilot`, "POST", { autopilot, task_ids: taskIds });
export const moveTask = (id, to, position) => write(`${taskPath(id)}/move`, "POST", { to, position });
export const retryTask = (id, notes) => write(`${taskPath(id)}/retry`, "POST", { notes });
export const getEvents = (id) => get(`${taskPath(id)}/events`);
export const postComment = (id, text) => write(`${taskPath(id)}/comments`, "POST", { text });
export const getStatus = () => get("/status");
export const getHealth = () => get("/health");

export function getRunLog({ project, from, to } = {}) {
    const query = new URLSearchParams();
    if (project) query.set("project", project);
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    const text = query.toString();
    const suffix = text ? `?${text}` : "";
    return get(`/run-log${suffix}`);
}
