import { appendFileSync, closeSync, constants, fstatSync, openSync, realpathSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

function openPidLog(file) {
    try {
        const tempDir = realpathSync(tmpdir());
        const target = resolve(file);
        const logPath = resolve(realpathSync(dirname(target)), basename(target));
        const fromTemp = relative(tempDir, logPath);
        if (!fromTemp || fromTemp === ".." || fromTemp.startsWith(`..${sep}`) || isAbsolute(fromTemp)) {
            throw new Error("Path is outside the OS temp directory.");
        }
        return openSync(logPath, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW);
    } catch (error) {
        console.error(`Refusing PID log: ${error.message}`);
        process.exit(1);
    }
}

const mode = process.argv[2];
if (mode === "exit") {
    console.error("startup failed");
    process.exit(4);
}
const port = Number(process.env.PORT);
const recordPort = mode === "exit-after-listen" || mode === "exit-after-listen-once";
let firstStart = true;
if (process.argv[3] !== undefined) {
    const log = openPidLog(process.argv[3]);
    firstStart = fstatSync(log).size === 0;
    appendFileSync(log, recordPort ? `${process.pid} ${port}\n` : `${process.pid}\n`);
    if (mode === "ignore-term") {
        process.on("SIGTERM", () => appendFileSync(log, "SIGTERM\n"));
    } else {
        closeSync(log);
    }
}
if (mode === "never-listen") {
    // Fail eventually if the runner does not enforce its deadline.
    await pause(5_000);
    process.exit(5);
}

async function readJson(request) {
    const chunks = [];
    for await (const chunk of request) {
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function sendBody(response, send) {
    if (mode === "fixed-hang-body") {
        return send(404, { error: "missing" });
    }
    if (mode === "hang-body-once" && !firstStart) {
        return send(200, {});
    }
    response.writeHead(200, { "content-type": "application/json" });
    return response.write("{");
}

let todo;
async function handleRequest(request, response) {
    const send = (status, body) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
    };
    if (request.url === "/ready") {
        return send(mode === "unready" ? 503 : 200, { ready: true });
    }
    if (request.url === "/pid") {
        return send(200, { pid: process.pid, ppid: process.ppid });
    }
    if (request.url === "/hang") {
        return;
    }
    if (request.url === "/hang-body") {
        return sendBody(response, send);
    }
    if (request.url === "/redirect") {
        return response.writeHead(302, { location: "https://example.invalid/" }).end();
    }
    if (request.url === "/todos" && request.method === "POST") {
        todo = await readJson(request);
        return send(201, { id: 1, todo });
    }
    if (request.url === "/todos/1" && request.method === "PATCH") {
        return send(200, await readJson(request));
    }
    if (request.url === "/todos") {
        return send(200, todo ? [{ id: 1, ...todo }] : []);
    }
    if (request.url === "/duplicate") {
        return send(200, [{ id: 1 }, { id: 1 }]);
    }
    return send(404, { error: "missing" });
}

createServer((request, response) => {
    if (request.url !== "/ui") {
        return handleRequest(request, response);
    }
    response.writeHead(200, { "content-type": "text/html" });
    return response.end(`<!doctype html>
        <h1>Todo list</h1>
        <label>New todo <input></label>
        <button>Add</button>
        <p></p>
        <script>
            document.querySelector('button').onclick = () => {
                document.querySelector('p').textContent = document.querySelector('input').value;
            };
        </script>`);
}).listen(port, "127.0.0.1", () => {
    if (mode === "exit-after-listen" || (mode === "exit-after-listen-once" && firstStart)) {
        writeSync(1, `Fixture listening on port ${port}\n`);
        writeSync(2, "Fixture exiting before readiness\n");
        process.exit(0);
    }
});
