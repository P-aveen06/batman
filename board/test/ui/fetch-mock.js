import { vi } from "vitest";

export function jsonReply(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: () => Promise.resolve(body),
    };
}

// routes: { "GET /projects": body | (options, url) => body, ... }. Unknown routes answer 404.
export function stubApi(routes) {
    const fetchMock = vi.fn(async (url, options = {}) => {
        const [pathname] = url.replace(/^\/api/, "").split("?");
        const key = `${options.method ?? "GET"} ${pathname}`;
        const route = routes[key];
        if (route === undefined) return jsonReply({ error: `No route for ${key}` }, 404);
        const body = typeof route === "function" ? await route(options, url) : route;
        if (body?.__status) return jsonReply(body.body, body.__status);
        return jsonReply(body);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

export const fixtures = {
    projects: [
        {
            id: "shelf", name: "Alpha Shop", description: "Stock for a small shop", repo: "owner/shelf",
            state: "running", state_changed_at: null,
            counts: { modules: 8, modules_done: 2, tasks: 20, merged: 5, todo: 20, active: 1, needs_you: 1 },
            gates: { integration: null, main: null },
        },
        {
            id: "desk", name: "Beta Desk", description: null, repo: "owner/desk",
            state: "paused", state_changed_at: null,
            counts: { modules: 0, modules_done: 0, tasks: 9, merged: 0, todo: 9, active: 0, needs_you: 0 },
            gates: { integration: null, main: null },
        },
    ],
    modules: {
        shelf: [{
            id: "m1", project_id: "shelf", key: "purchase", title: "Module one", goal: "", status: "needs_you",
            position: 1, total: 4, merged: 0, depends_on: [], waiting_for: [], tasks: [],
        }],
        desk: [],
    },
    tasks: {
        todo: [], build: [{
            id: "t1", title: "Coverage subtask", project_id: "shelf", module_id: "m1", module_position: 3, column: "build",
            run_status: "needs_you", needs_you_reason: "Sonar needs 80%.", attempt: 3, retry_limit: 3,
            blocker: { code: "retry_limit", detail: "The new code is 76% covered by tests." },
        }],
        validation: [], in_pr: [], on_hold: [],
    },
};
