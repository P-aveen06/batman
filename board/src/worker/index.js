import { readConfig } from "./config.js";
import { HttpError, json } from "./http.js";
import { authorize, harnessRoutes } from "./routes/harness.js";
import { insightRoutes } from "./routes/insights.js";
import { projectRoutes } from "./routes/projects.js";
import { taskRoutes } from "./routes/tasks.js";

// Every write other than the harness's calls needs the board key when BOARD_API_KEY is set.
// When it is unset or empty, board writes are open. Reads stay open either way.
function authorizeBoard(request, key) {
    if (!key) return;
    if (request.headers.get("Authorization") !== `Bearer ${key}`) {
        throw new HttpError(401, "A board key is needed to make changes");
    }
}

async function route(request, env, config) {
    const { pathname } = new URL(request.url);
    const harness = pathname.startsWith("/api/harness/");
    if (harness) authorize(request, config.harnessToken);
    else if (request.method !== "GET") authorizeBoard(request, config.boardApiKey);
    const clock = new Date();
    const context = { request, database: env.DB, config, clock, now: clock.toISOString() };
    const routes = harness ? harnessRoutes : [...taskRoutes, ...projectRoutes, ...insightRoutes];
    for (const [method, pattern, handler] of routes) {
        if (method !== request.method) continue;
        const match = pattern.exec(pathname);
        if (match) return handler(context, match[1]);
    }
    return json({ error: "Not found" }, 404);
}

export default {
    async fetch(request, env) {
        let config;
        try {
            config = readConfig(env);
        } catch (error) {
            return json({ error: error.message }, 500);
        }
        try {
            return await route(request, env, config);
        } catch (error) {
            if (error instanceof HttpError) return json({ error: error.message }, error.status);
            console.error(error);
            return json({ error: "Internal server error" }, 500);
        }
    },
};
