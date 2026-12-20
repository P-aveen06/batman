import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

const READY_MS = 20_000;
const HOST = "127.0.0.1";
const builds = new Map();
const git = promisify(execFile);

function launch(command, cwd, extraEnv = {}, detached = false) {
    const env = { ...process.env, ...extraEnv };
    delete env.OPENCODE_API_KEY;
    const child = spawn(command, { cwd, shell: true, detached, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
        stream.on("data", (chunk) => { output = (output + chunk.toString()).slice(-4000); });
    }
    const done = new Promise((resolve) => {
        child.once("error", (error) => resolve({ error }));
        child.once("close", (code, signal) => resolve({ code, signal }));
    });
    return { child, done, output: () => output.trim() };
}

async function runCommand(command, cwd) {
    if (!command) {
        return;
    }
    const process = launch(command, cwd);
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

function signalGroup(child, signal) {
    if (child.pid !== undefined) {
        try {
            process.kill(-child.pid, signal);
        } catch (error) {
            if (error.code !== "ESRCH") {
                throw error;
            }
        }
    }
}

async function stopApp({ child, done }) {
    signalGroup(child, "SIGTERM");
    const graceful = await Promise.race([done.then(() => true), pause(750, false, { ref: false })]);
    // The shell may have exited before a descendant did; address the entire group.
    signalGroup(child, "SIGKILL");
    if (!graceful) {
        await done;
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
    const app = launch(startCmd, repoDir, { PORT: String(port) }, true);
    try {
        await ready(readyUrl, app, Math.min(readyTimeoutMs, READY_MS)).finally(() => onStart(performance.now() - started));
        return await run(baseUrl);
    } finally {
        await stopApp(app);
    }
}
