import { execFile } from "node:child_process";
import { closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { environmentSecrets, safeText } from "./config.js";

export const RUN_EVENTS = Object.freeze([
    "harness_start", "recovery", "claim", "step_started", "step_succeeded", "step_failed", "step_replayed",
    "hold_requested", "paused", "resumed", "lease_lost", "card_moved", "limit_hit", "model_call", "tool_call",
    "tirion_run", "idle", "shutdown", "health_check_failed", "health_check_recovered", "workspace_cleanup",
    "wait_started", "wait_ended", "disk_low", "disk_ok",
]);

const LEVELS = new Set(["info", "warn", "error"]);
const CARD_EVENTS = new Set([
    "claim", "step_failed", "hold_requested", "resumed", "limit_hit", "tirion_run",
]);
const SENSITIVE_KEY = /headers?|authorization|cookie|token|secret|password|api[_-]?key|lease[_-]?epoch/iu;
const TOKEN_FIELDS = ["in", "out", "cached", "reasoning"];
const exec = promisify(execFile);

function safeDetails(value, secrets) {
    if (typeof value === "string") return safeText(value, secrets);
    if (Array.isArray(value)) return value.map((item) => safeDetails(item, secrets));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !SENSITIVE_KEY.test(key))
        .map(([key, item]) => [safeText(key, secrets), safeDetails(item, secrets)]));
}

function toLine(entry, sha, pid, secrets) {
    const { level = "info", event, card, project, job, attempt, step, duration_ms, tokens, model, details } = entry;
    if (!RUN_EVENTS.includes(event)) throw new Error("Unknown run event");
    if (!LEVELS.has(level)) throw new Error("Unknown run log level");
    const counts = tokens && Object.fromEntries(TOKEN_FIELDS.filter((key) => Number.isFinite(tokens[key]))
        .map((key) => [key, tokens[key]]));
    const fields = {
        // A card without a project has no project key, not a null one.
        ts: new Date().toISOString(), level, event, card, project: project ?? undefined, job, attempt, step, duration_ms,
        tokens: counts, model, sha, pid,
        details: safeDetails(details, secrets),
    };
    return JSON.stringify(fields, (key, value) => {
        if (["ts", "level", "event"].includes(key) || typeof value !== "string") return value;
        return safeText(value, secrets);
    });
}

export function createRunLog({ file, sha, pid = process.pid, mirror, secrets = [] }) {
    const redactions = [...secrets, ...environmentSecrets()];

    function append(entry) {
        const line = toLine(entry, sha, pid, redactions);
        mkdirSync(dirname(file), { recursive: true });
        const fd = openSync(file, "a", 0o600);
        try {
            writeFileSync(fd, `${line}\n`);
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        return line;
    }

    function write(entry) {
        const line = append(entry);
        if (!mirror || !CARD_EVENTS.has(entry.event)) return;
        const saved = JSON.parse(line);
        void Promise.resolve().then(() => mirror(saved)).catch(() => {
            const { event, card, project, job, attempt, step } = saved;
            append({ level: "warn", event, card, project, job, attempt, step, details: { reason: "mirror_failed" } });
        }).catch(() => { /* Even a local write failure must not escape from the detached mirror. */ });
    }

    return {
        sha,
        write,
        info: (event, fields) => write({ ...fields, event, level: "info" }),
        warn: (event, fields) => write({ ...fields, event, level: "warn" }),
        error: (event, fields) => write({ ...fields, event, level: "error" }),
    };
}

export async function harnessSha(repoDir) {
    try {
        const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
        return stdout.trim() || "unknown";
    } catch {
        return "unknown";
    }
}

export const runLogFile = (dataDir) => join(dataDir, "state", "run-log.jsonl");

const TAIL_BYTES = 64 * 1024;

function timeOf(line) {
    try {
        const { ts } = JSON.parse(line);
        return typeof ts === "string" ? ts : undefined;
    } catch {
        return undefined;
    }
}

// The ts of the last complete line in the last 64 KB of the log. A line cut at either end of that window is not read.
export function lastLogTime(file) {
    let fd;
    try {
        fd = openSync(file, "r");
    } catch (error) {
        if (error.code === "ENOENT") return undefined;
        throw error;
    }
    try {
        const { size } = fstatSync(fd);
        const start = Math.max(0, size - TAIL_BYTES);
        const buffer = Buffer.alloc(size - start);
        readSync(fd, buffer, 0, buffer.length, start);
        // The first line may begin before the window. The last one has no newline after it yet, so it may be cut.
        const lines = buffer.toString("utf8").split("\n").slice(start > 0 ? 1 : 0, -1);
        return lines.reverse().map(timeOf).find(Boolean);
    } finally {
        closeSync(fd);
    }
}
