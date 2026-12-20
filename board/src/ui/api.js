async function request(path, method = "GET", data) {
    const options = data === undefined ? { method } : {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    };
    const response = await fetch(`/api${path}`, options);
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? `Request failed (${response.status})`);
    }
    return response.json();
}

const taskPath = (id) => `/tasks/${encodeURIComponent(id)}`;

export const getTasks = () => request("/tasks");
export const getUsage = () => request("/usage");
export const createTask = (card) => request("/tasks", "POST", card);
export const updateTask = (id, patch) => request(taskPath(id), "PATCH", patch);
export const moveTask = (id, to, position) => request(`${taskPath(id)}/move`, "POST", { to, position });
export const retryTask = (id, notes) => request(`${taskPath(id)}/retry`, "POST", { notes });
export const getEvents = (id) => request(`${taskPath(id)}/events`);
export const postComment = (id, text) => request(`${taskPath(id)}/comments`, "POST", { text });
