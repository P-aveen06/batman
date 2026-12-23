import { once } from "node:events";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";

const NEXT_JOB = { build: "validation", validation: "ship" };

// A small stand-in for the board: it hands out one ticket, job by job, and keeps what the harness reports.
export function createFakeBoard(ticket) {
    const seen = { projects: [], modules: [], events: [], results: [], sessions: [], epochs: 0, stops: 0 };
    let job = null;
    let lease = null;
    let card = { attempt: 1, acceptance_checks: [], retry_limit: 3, ...ticket };

    function claim({ holder, projects }) {
        if (!job || lease || !projects.includes(card.project_id)) return { status: 204 };
        lease = { task_id: card.id, holder, job, epoch_id: `epoch-${++seen.epochs}` };
        const project = { id: card.project_id, repo: `simulated_run/${card.project_id}` };
        return { status: 200, body: { task: card, lease, project, module: null } };
    }

    function result(body) {
        seen.results.push(body);
        if (body.branch) card = { ...card, branch: body.branch };
        lease = null;
        job = body.outcome === "done" ? NEXT_JOB[body.job] ?? null : null;
        return { status: 200, body };
    }

    function taskRoute(name, body) {
        if (name === "heartbeat") return lease ? { status: 200, body: { hold_requested: false } } : { status: 409, body: {} };
        if (name === "result") return result(body);
        if (name === "acceptance-checks") card = { ...card, acceptance_checks: body.acceptance_checks };
        if (name === "events") seen.events.push(body);
        if (name === "sessions") seen.sessions.push(body);
        return { status: 200, body };
    }

    function route(method, path, body) {
        if (path === "/api/harness/claim") return claim(body);
        if (path.startsWith("/api/harness/tasks/")) return taskRoute(path.split("/").at(-1), body);
        if (path === "/api/harness/stopped") seen.stops += 1;
        if (path.startsWith("/api/harness/")) return { status: 200, body: {} };
        if (method === "GET") return { status: path === "/api/missing" ? 404 : 200, body: { path } };
        seen[path.endsWith("/modules") ? "modules" : "projects"].push(body);
        return { status: 201, body };
    }

    const server = createServer(async (req, res) => {
        const isEmpty = req.method === "GET" || req.url === "/api/harness/stopped";
        const body = isEmpty ? undefined : await json(req);
        const { status, body: answer } = route(req.method, req.url, body);
        res.writeHead(status, { "Content-Type": "application/json" }).end(answer === undefined ? undefined : JSON.stringify(answer));
    });
    return {
        seen,
        start() { job = "build"; },
        async listen() {
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            return { url: `http://127.0.0.1:${server.address().port}`, stop() { server.closeAllConnections(); server.close(); } };
        },
    };
}
