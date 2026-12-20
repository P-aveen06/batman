import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

const READY_MS = 20_000;
const STOP_MS = 2_000;
const HOST = "127.0.0.1";
const builds = new Map();
const git = promisify(execFile);

function splitStartCommand(command) {
    if (typeof command !== "string") {
        throw new TypeError("startCmd must be a string.");
    }
    const args = [];
    let arg;
    let end = 0;
    // Tokenize quotes and escapes without shell expansion or operators.
    const tokens = /(\s+)|"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)|([^\s"'\\]+)/syu;
    for (let match = tokens.exec(command); match !== null; match = tokens.exec(command)) {
        const [, space, doubleQuoted, singleQuoted, escaped, bare] = match;
        end = tokens.lastIndex;
        if (space) {
            if (arg !== undefined) {
                args.push(arg);
                arg = undefined;
            }
        } else {
            const part = doubleQuoted?.replace(/\\(["\\$`])/gu, "$1") ?? singleQuoted ?? escaped ?? bare;
            arg = (arg ?? "") + part;
        }
    }
    if (arg !== undefined) {
        args.push(arg);
    }
    if (end !== command.length || !args[0]) {
        throw new Error("startCmd must contain an executable and valid quoting and escapes.");
    }
    return args;
}

function launch(command, args, options) {
    const env = { ...process.env, ...options.env };
    delete env.OPENCODE_API_KEY;
    const child = spawn(command, args, { ...options, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
        stream.on("data", (chunk) => { output = (output + chunk.toString()).slice(-4000); });
    }
    const done = new Promise((resolve) => {
        child.once("error", (error) => resolve({ error }));
        child.once("close", (code, signal) => resolve({ code, signal }));
    });
    // Register before readiness polling, since the app can exit at any time.
    const exited = new Promise((resolve) => child.once("exit", resolve));
    return { child, done, exited, output: () => output.trim() };
}

async function runCommand(command, cwd) {
    if (!command) {
        return;
    }
    const process = launch(command, [], { cwd, shell: true });
    const { code, signal, error } = await process.done;
    if (code !== 0) {
        throw new Error(`${command} failed (${error?.message ?? signal ?? code}): ${process.output()}`);
    }
}

export async function prepareApp({ repoDir = process.cwd(), revision, installCmd, buildCmd }) {
    const cwd = await realpath(repoDir);
    const head = revision ?? await git("git", ["rev-parse", "HEAD"], { cwd }).then(({ stdout }) => stdout.trim(), () => null);
    const key = JSON.stringify([cwd, head, installCmd, buildCmd]);
    if (!builds.has(key)) {
        builds.set(key, (async () => {
            await runCommand(installCmd, cwd);
            await runCommand(buildCmd, cwd);
        })().catch((error) => {
            builds.delete(key);
            throw error;
        }));
    }
    await builds.get(key);
}

async function freePort() {
    const server = createServer();
    server.listen(0, HOST);
    await once(server, "listening");
    const { port } = server.address();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    return port;
}

function signalGroup(pid, signal) {
    try {
        process.kill(-pid, signal);
    } catch (error) {
        if (error.code !== "ESRCH") {
            throw error;
        }
    }
}

async function stopApp({ child, exited }) {
    const { pid } = child;
    if (pid === undefined) {
        return; // A failed spawn has no child and will not emit "exit".
    }
    signalGroup(pid, "SIGTERM");
    const controller = new AbortController();
    try {
        const graceful = await Promise.race([
            exited.then(() => true), pause(STOP_MS, false, { signal: controller.signal, ref: false }),
        ]);
        if (!graceful) {
            signalGroup(pid, "SIGKILL");
            await exited;
        }
    } finally {
        controller.abort();
    }
}

async function ready(url, app, readyTimeoutMs) {
    const deadline = performance.now() + readyTimeoutMs;
    const controller = new AbortController();
    const stopped = app.done.then(({ error, code, signal }) => {
        throw new Error(`App exited before it was ready (${error?.message ?? signal ?? code}): ${app.output()}`);
    });
    const poll = async () => {
        while (!controller.signal.aborted && performance.now() < deadline) {
            const signal = AbortSignal.any([
                controller.signal, AbortSignal.timeout(Math.max(1, Math.min(500, Math.ceil(deadline - performance.now())))),
            ]);
            const response = await fetch(url, { signal, redirect: "manual" }).catch(() => null);
            await response?.body?.cancel();
            if (response?.status === 200) {
                return;
            }
            await pause(Math.min(50, Math.max(0, deadline - performance.now())));
        }
        const reason = `App did not become ready at ${url.pathname} within ${readyTimeoutMs} ms.`;
        throw new Error(`${reason} ${app.output()}`.trimEnd());
    };
    try {
        await Promise.race([stopped, poll()]);
    } finally {
        controller.abort();
    }
}

export async function withApp({ repoDir = process.cwd(), startCmd, readyPath, readyTimeoutMs = READY_MS }, run, onStart = () => {}) {
    const started = performance.now();
    const port = await freePort();
    const baseUrl = `http://${HOST}:${port}`;
    const readyUrl = new URL(readyPath, baseUrl);
    if (readyUrl.origin !== baseUrl) {
        throw new Error("readyPath must be on the local app.");
    }
    const [command, ...args] = splitStartCommand(startCmd);
    const app = launch(command, args, { cwd: repoDir, detached: true, env: { PORT: String(port) } });
    try {
        await ready(readyUrl, app, Math.min(readyTimeoutMs, READY_MS)).finally(() => onStart(performance.now() - started));
        return await run(baseUrl);
    } finally {
        await stopApp(app);
    }
}
