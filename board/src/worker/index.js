import { readConfig } from "./config.js";
import { HttpError, json } from "./http.js";
import { authorize, harnessRoutes } from "./routes/harness.js";
import { taskRoutes } from "./routes/tasks.js";

async function route(request, env, config) {
    const { pathname } = new URL(request.url);
    const harness = pathname.startsWith("/api/harness/");
    if (harness) authorize(request, config.harnessToken);
    const clock = new Date();
    const context = { request, database: env.DB, config, clock, now: clock.toISOString() };
    for (const [method, pattern, handler] of harness ? harnessRoutes : taskRoutes) {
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
