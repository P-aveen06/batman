import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { hasStaleDependencyInstall, installDependencies } from "../install-dependencies.js";
import { COMMAND_LIMITS_MS, runShell, stoppedLine } from "../run-shell.js";

const READY_MS = 20_000;
const STOP_MS = 2_000;
const HOST = "127.0.0.1";
const builds = new Map();
const git = promisify(execFile);

class EarlyAppExit extends Error {}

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

// The app and its install and build never receive the key of the agents' model.
function processEnv(extra) {
    const env = { ...process.env, ...extra };
    delete env.OPENCODE_API_KEY;
    delete env.OPENAI_API_KEY;
    return env;
}

function launch(command, args, options) {
    const env = processEnv(options.env);
    const spawnedAt = performance.now();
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
    const exited = new Promise((resolve) => {
        child.once("error", (error) => resolve({ error }));
        child.once("exit", (code, signal) => resolve({ code, signal, elapsedMs: performance.now() - spawnedAt }));
    });
    return { child, done, exited, output: () => output.trim() };
}

async function runCommand(command, cwd, timeoutMs) {
    if (!command) {
        return;
    }
    let output = "";
    const { code, signal, error, timedOut } = await runShell(command, {
        cwd, env: processEnv(), timeoutMs, onOutput: (chunk) => { output = (output + chunk).slice(-4000); },
    });
    if (timedOut || code !== 0) {
        const reason = timedOut ? stoppedLine(timeoutMs) : error?.message ?? signal ?? code;
        throw new Error(`${command} failed (${reason}): ${output.trim()}`);
    }
}

export async function prepareApp({ repoDir = process.cwd(), revision, installCmd, buildCmd, limits = COMMAND_LIMITS_MS }) {
    const cwd = await realpath(repoDir);
    const head = revision ?? await git("git", ["rev-parse", "HEAD"], { cwd }).then(({ stdout }) => stdout.trim(), () => null);
    const key = JSON.stringify([cwd, head, installCmd, buildCmd]);
    const previous = builds.get(key);
    if (previous && installCmd) {
        await previous;
        if (await hasStaleDependencyInstall(cwd) && builds.get(key) === previous) builds.delete(key);
    }
    if (!builds.has(key)) {
        builds.set(key, (async () => {
            await installDependencies(cwd, installCmd, async (command, workspace) => {
                await runCommand(command, workspace, limits.install);
                return { pass: true };
            });
            await runCommand(buildCmd, cwd, limits.build);
        })().catch((error) => {
            builds.delete(key);
            throw error;
        }));
    }
    await builds.get(key);
}

async function probePort(port, host) {
    const server = createServer();
    server.listen(port, host);
    await once(server, "listening");
    const address = server.address();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    return address.port;
}

async function freePort(previousPort) {
    while (true) {
        const port = await probePort(0, HOST);
        if (port === previousPort) {
            continue;
        }
        try {
            // With no host, Node tries the IPv6 wildcard and falls back to IPv4 if unavailable.
            return await probePort(port);
        } catch (error) {
            if (error.code !== "EADDRINUSE") {
                throw error;
            }
        }
    }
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
    let exit;
    try {
        exit = await Promise.race([app.exited, poll()]);
    } finally {
        controller.abort();
    }
    if (exit === undefined) {
        return;
    }
    if (exit.error) {
        throw exit.error;
    }
    // Drain the tail without waiting indefinitely for descendants that inherit the pipes.
    await Promise.race([app.done, pause(50, undefined, { ref: false })]);
    const { code, signal, elapsedMs } = exit;
    throw new EarlyAppExit(`App exited before it was ready (code=${code}, signal=${signal}, pid=${app.child.pid}, port=${url.port}, ${Math.round(elapsedMs)} ms since spawn): ${app.output()}`.trimEnd());
}

export async function withApp({ repoDir = process.cwd(), startCmd, readyPath, readyTimeoutMs = READY_MS }, run, onStart = () => {}) {
    const [command, ...args] = splitStartCommand(startCmd);
    let port;
    for (let startRetries = 0; ; startRetries++) {
        const started = performance.now();
        port = await freePort(port);
        const baseUrl = `http://${HOST}:${port}`;
        const readyUrl = new URL(readyPath, baseUrl);
        if (readyUrl.origin !== baseUrl) {
            throw new Error("readyPath must be on the local app.");
        }
        const app = launch(command, args, { cwd: repoDir, detached: true, env: { PORT: String(port) } });
        try {
            try {
                await ready(readyUrl, app, Math.min(readyTimeoutMs, READY_MS));
            } catch (error) {
                if (!(error instanceof EarlyAppExit) || startRetries === 1) {
                    throw error;
                }
                continue;
            } finally {
                onStart(performance.now() - started, startRetries);
            }
            return await run(baseUrl);
        } finally {
            await stopApp(app);
        }
    }
}
