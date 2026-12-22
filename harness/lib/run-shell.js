import { spawn } from "node:child_process";

// The longest a harness command may run. Agents and Tirion have no limit.
export const COMMAND_LIMITS_MS = Object.freeze({ git: 300_000, install: 600_000, test: 600_000, build: 600_000 });

const KILL_AFTER_MS = 5_000;
// After the leader exits, a grandchild that left the process group can keep the pipes open: stop waiting for them.
const DRAIN_MS = 100;
// After a normal exit the output may still be queued in the pipes on a busy machine, so wait longer for it.
const COMPLETE_MS = 5_000;
const ignore = () => {};

export function limitText(ms) {
    const minutes = ms / 60_000;
    if (!Number.isInteger(minutes)) return `${ms} ms`;
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

export function stoppedLine(timeoutMs) {
    return `Stopped after ${limitText(timeoutMs)}: the command did not finish.`;
}

export class CommandTimeoutError extends Error {
    constructor(label, timeoutMs, { failureKind = null, source = null } = {}) {
        super(`${label} was stopped after ${limitText(timeoutMs)}`);
        this.name = "CommandTimeoutError";
        this.failureKind = failureKind;
        this.source = source;
    }
}

function signalGroup(pid, signal) {
    try {
        process.kill(-pid, signal);
    } catch {
        // ESRCH: the group has already gone. A timer has nowhere to report anything else.
    }
}

// Runs a file in its own process group, so that a limit stops everything the command started. Resolves with
// { code, signal, timedOut, overflow, incomplete, error }; `error` is set only when the command could not start, and
// `incomplete` when output was still open after a normal exit and the wait for it ran out.
export function runProcess(file, args, { cwd, env, shell = false, timeoutMs, killAfterMs = KILL_AFTER_MS, completeMs = COMPLETE_MS, maxBuffer = Infinity, onStdout = ignore, onStderr = ignore }) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("timeoutMs must be a positive integer");
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(file, args, { cwd, env, shell, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        } catch (error) {
            resolve({ code: null, signal: null, timedOut: false, overflow: false, incomplete: false, error });
            return;
        }
        let exit = { code: null, signal: null };
        let failure;
        let timedOut = false;
        let overflow = false;
        let bytes = 0;
        let terminating = false;
        let done = false;
        let timer;
        let killTimer;
        let drainTimer;
        const finish = (incomplete = false) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearTimeout(killTimer);
            clearTimeout(drainTimer);
            child.stdout.destroy();
            child.stderr.destroy();
            resolve({ ...exit, timedOut, overflow, incomplete, error: failure });
        };
        const terminate = () => {
            if (terminating) return;
            terminating = true;
            signalGroup(child.pid, "SIGTERM");
            killTimer = setTimeout(signalGroup, killAfterMs, child.pid, "SIGKILL");
        };
        timer = setTimeout(() => {
            timedOut = true;
            terminate();
        }, timeoutMs);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            bytes += Buffer.byteLength(chunk);
            if (bytes > maxBuffer) {
                overflow = true;
                terminate();
            }
            onStdout(chunk);
        });
        child.stderr.on("data", onStderr);
        child.once("error", (error) => {
            failure = error;
            finish();
        });
        child.once("exit", (code, signal) => {
            exit = { code, signal };
            clearTimeout(timer);
            clearTimeout(killTimer);
            // Whatever the command left running in its group must not outlive it.
            signalGroup(child.pid, "SIGKILL");
            // A limit already cut the output short, so only a normal exit waits for the rest of it.
            drainTimer = timedOut || overflow ? setTimeout(finish, DRAIN_MS) : setTimeout(finish, completeMs, true);
        });
        child.once("close", () => finish());
    });
}

// Output from both streams goes to onOutput as text. The caller decides what to keep.
export function runShell(command, { cwd, env, timeoutMs, killAfterMs, onOutput = ignore } = {}) {
    return runProcess(command, [], { cwd, env, shell: true, timeoutMs, killAfterMs, onStdout: onOutput, onStderr: onOutput });
}
