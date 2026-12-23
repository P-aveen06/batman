import { createServer, request as proxyRequest } from "node:http";
import { json as readJson } from "node:stream/consumers";
import { recentLines, readRunLog, restartStory } from "./log-view.js";
import { pullHtml } from "./pull-page.js";
import { OWNER } from "./settings.js";
import { addProject, projectFromName } from "./tickets.js";

const LOG_LINES = 14;
const PULL_PAGE = new RegExp(`^/${OWNER}/([a-z0-9-]+)/pull/(\\d+)$`, "u");

const reply = (status, body) => ({ status, type: "application/json", text: JSON.stringify(body) });

// One address for everything a judge opens: the board, the plug and the simulated pull requests. The harness reaches the
// simulated GitHub and SonarQube here too.
export function createJudgeServer({ boardUrl, dir, plug, services, logFile }) {
    async function status() {
        const entries = await readRunLog(logFile);
        return reply(200, { plug: plug.status(), story: restartStory(entries), log: recentLines(entries, LOG_LINES) });
    }

    async function setPlug({ in: pluggedIn }) {
        if (pluggedIn) plug.plugIn();
        else await plug.pull();
        return status();
    }

    async function newProject({ name }) {
        const project = projectFromName(name);
        await addProject({ boardUrl, dir }, project);
        return reply(201, { id: project.id });
    }

    async function service(call, req, prefix, url) {
        const body = ["POST", "PUT", "PATCH"].includes(req.method) ? await readJson(req) : undefined;
        const path = url.pathname.slice(prefix.length);
        const { status: code, body: answer } = await call(req.method, path, url.searchParams, body);
        return reply(code, answer);
    }

    async function judgeRoute(req, url) {
        if (req.method === "GET" && url.pathname === "/judge/status") return status();
        // Another website can't send this header without asking first, so it can't press the buttons.
        if (req.method !== "POST" || req.headers["x-batman-judge"] !== "1") return undefined;
        if (url.pathname === "/judge/plug") return setPlug(await readJson(req));
        if (url.pathname === "/judge/projects") return newProject(await readJson(req));
        return undefined;
    }

    async function route(req, url) {
        if (url.pathname.startsWith("/github/")) return service(services.github, req, "/github", url);
        if (url.pathname.startsWith("/sonar/")) return service((_method, ...rest) => services.sonar(...rest), req, "/sonar", url);
        const pull = PULL_PAGE.exec(url.pathname);
        if (pull) return { status: 200, type: "text/html; charset=utf-8", text: pullHtml(await services.pullPage(pull[1], pull[2])) };
        return judgeRoute(req, url);
    }

    function toBoard(req, res) {
        const target = new URL(boardUrl);
        const forwarded = proxyRequest({
            host: target.hostname, port: target.port, method: req.method, path: req.url, headers: { ...req.headers, host: target.host },
        }, (answer) => {
            res.writeHead(answer.statusCode, answer.headers);
            answer.pipe(res);
        });
        forwarded.once("error", () => {
            if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
            res.end("The board does not answer.");
        });
        req.pipe(forwarded);
    }

    return createServer(async (req, res) => {
        try {
            const answer = await route(req, new URL(req.url, boardUrl));
            if (!answer) return toBoard(req, res);
            res.writeHead(answer.status, { "Content-Type": answer.type, "Cache-Control": "no-store" }).end(answer.text);
        } catch (error) {
            const code = error instanceof RangeError || error instanceof SyntaxError ? 400 : error.status ?? 500;
            res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify({ message: error.message }));
        }
    });
}
