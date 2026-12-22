import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readBootId } from "./boot-id.js";
import { appEnv, environmentSecrets, safeError, safeText, subprocessEnv } from "./config.js";
import { createEventReader } from "./tirion-events.js";

const TERM_GRACE_MS = 10_000;
const OUTPUT_LIMIT = 8 * 1024 * 1024;
const MARKER_BYTES = 256;
const PRIVATE_READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const pgidFile = (workspace) => join(workspace, ".nightshift", "tirion.pgid");

// Tirion runs through sudo as another user, so its group cannot be signalled, and it is still running.
export class UnstoppableProcessError extends Error {
    constructor() {
        super("Tirion could not be stopped; the harness restarts to clear it");
        this.name = "UnstoppableProcessError";
    }
}

// A Tirion run that ended without its result. The kind says whether another try can help, and the step is where it stopped.
export class TirionFailedError extends Error {
    constructor(message, { failureKind = null, waitCode = null, step = null } = {}) {
        super(message);
        this.name = "TirionFailedError";
        this.failureKind = failureKind;
        this.waitCode = waitCode;
        this.step = step;
        this.source = "chatgpt";
    }
}

export function tirionArgv({ workspace, resultFile, alias, config }) {
    if (typeof alias !== "string" || !/^[A-Za-z0-9-]+$/u.test(alias)) {
        throw new TypeError("Invalid Tirion session alias");
    }
    const { bin, runAs, profile, model, reasoning, timeoutSeconds } = config.tirion;
    if (typeof bin !== "string" || !bin || bin.startsWith("-")) throw new TypeError("Invalid Tirion executable");
    const args = [
        "-C", workspace, "--mode", "build", "--access", "workspace",
        "--build-provider-profile", profile, "--build-base-model", model, "--reasoning-effort", reasoning,
        "--prompt-permission-mode", "fail-on-ask", "--session-id", alias, "--format", "jsonl",
        "--result-file", resultFile, "--timeout", String(timeoutSeconds), "-q", "-p", "-",
    ];
    return runAs ? { command: "sudo", args: ["-n", "-u", runAs, "-H", bin, ...args] } : { command: bin, args };
}

function parsePgid(value) {
    const pgid = Number(value);
    return /^[1-9]\d*$/u.test(value) && pgid > 1 && pgid <= 0x7fffffff ? pgid : null;
}

// False once the group is gone. EPERM means a live group that this user may not signal.
function signalGroup(pgid, signal) {
    try {
        process.kill(-pgid, signal);
        return true;
    } catch (error) {
        if (error.code === "ESRCH") return false;
        if (error.code === "EPERM") throw new UnstoppableProcessError();
        throw error;
    }
}

function unlinkIfPresent(file) {
    try {
        unlinkSync(file);
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}

// The marker is `<pgid> <boot id>`. The old format has only the pgid, and a boot id is null where none is available.
function parseMarker(text) {
    const [pgidText, boot = "", ...extra] = text.trim().split(/\s+/u);
    const pgid = parsePgid(pgidText);
    return pgid && extra.length === 0 ? { pgid, boot: boot || null } : null;
}

function markerText(pgid, boot) {
    return boot ? `${pgid} ${boot}\n` : `${pgid}\n`;
}

function readMarker(file) {
    let fd;
    try {
        fd = openSync(file, PRIVATE_READ);
        if (!fstatSync(fd).isFile()) return null;
        const buffer = Buffer.alloc(MARKER_BYTES);
        const size = readSync(fd, buffer, 0, buffer.length);
        return size < buffer.length ? parseMarker(buffer.toString("utf8", 0, size)) : null;
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ELOOP") return null;
        throw error;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

function isHarnessGroup(pgid) {
    const options = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: subprocessEnv() };
    // Darwin ps is setuid, so use pgrep there (its -a includes ancestors).
    if (process.platform === "darwin") {
        const hasHarnessPid = (group) => {
            const probe = spawnSync("/usr/bin/pgrep", ["-a", "-g", String(group), "-P", String(process.ppid)], options);
            if (probe.error || (probe.status !== 0 && probe.status !== 1)) throw new Error("Cannot verify group membership");
            return (probe.stdout ?? "").trim().split(/\s+/u).includes(String(process.pid));
        };
        // Verify the probe can find us before relying on a negative result.
        if (!hasHarnessPid(0)) throw new Error("Cannot verify group membership");
        return hasHarnessPid(pgid);
    }
    const ownGroup = parsePgid(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(process.pid)], options).trim());
    if (!ownGroup) throw new Error("Cannot verify group membership");
    return pgid === ownGroup;
}

// A marker from an earlier boot names a pid that the reboot has ended, so it is dropped without a signal.
function fromEarlierBoot({ boot }) {
    const current = readBootId();
    return Boolean(boot && current && boot !== current);
}

function staleGroup(marker) {
    if (!marker || fromEarlierBoot(marker)) return null;
    const { pgid } = marker;
    if (pgid === process.pid || pgid === process.ppid) return null;
    return signalGroup(pgid, 0) && !isHarnessGroup(pgid) ? pgid : null;
}

export function reapStaleTirion(workspace, log) {
    let pgid = null;
    try {
        const dir = join(workspace, ".nightshift");
        const file = pgidFile(workspace);
        const info = lstatSync(dir, { throwIfNoEntry: false });
        if (!info) return false;
        if (!info.isDirectory()) throw new Error("Invalid Tirion state directory");
        const stale = staleGroup(readMarker(file));
        if (stale !== null && signalGroup(stale, "SIGKILL")) pgid = stale;
        unlinkIfPresent(file);
    } catch (error) {
        if (error instanceof UnstoppableProcessError) throw error;
        // Native filesystem/child-process errors can contain paths or argv.
        throw new Error("Unable to reap stale Tirion process group");
    }
    if (pgid !== null) {
        try {
            log?.warn("recovery", { details: { reason: "stale_tirion", pgid } });
        } catch {
            throw new Error("Unable to log Tirion recovery");
        }
    }
    return pgid !== null;
}

async function closesWithin(closed, ms) {
    const timer = new AbortController();
    try {
        return await Promise.race([closed.then(() => true), sleep(ms, false, { signal: timer.signal })]);
    } finally {
        timer.abort();
    }
}

async function stopGroup(pgid, closed, graceMs) {
    try {
        if (!signalGroup(pgid, "SIGTERM")) return;
        const deadline = performance.now() + graceMs;
        while (signalGroup(pgid, 0)) {
            const remaining = deadline - performance.now();
            if (remaining <= 0) {
                signalGroup(pgid, "SIGKILL");
                return;
            }
            await sleep(Math.min(50, remaining));
        }
    } catch (error) {
        if (!(error instanceof UnstoppableProcessError)) throw error;
        // Only the child itself can end a sudo run now. A service stop signals the whole cgroup, so wait for that.
        if (await closesWithin(closed, graceMs)) return;
        throw error;
    }
}

function capture(stream) {
    let chunks = [];
    let bytes = 0;
    let failed = false;
    stream.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > OUTPUT_LIMIT) chunks = [];
        else chunks.push(chunk);
    });
    stream.on("error", () => { failed = true; });
    return () => {
        // Never persist a truncated byte sequence: it might contain part of a secret.
        if (failed || bytes > OUTPUT_LIMIT) return "[Tirion output omitted: stream error or size limit]\n";
        return Buffer.concat(chunks, bytes).toString("utf8");
    };
}

async function launch({ command, args, marker, briefText, signal, env, graceMs, reader }) {
    const child = spawn(command, args, { detached: true, env, stdio: ["pipe", "pipe", "pipe"] });
    let spawnFailed = false;
    const closed = new Promise((resolve) => {
        child.once("error", () => { spawnFailed = true; });
        child.once("close", (code, exitSignal) => resolve({ code, signal: exitSignal, spawnFailed }));
    });
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    // Events are logged as they arrive. The log is best effort, so an exception here must not end the run.
    child.stdout.on("data", (chunk) => {
        try {
            reader.push(chunk);
        } catch {
            // Intentionally ignored: see above.
        }
    });
    // Tirion may terminate before consuming its full prompt.
    child.stdin.on("error", () => {});

    let ownsMarker = false;
    let canRemoveMarker = false;
    let aborting;
    let rejectStop;
    const stopFailure = new Promise((_, reject) => { rejectStop = reject; });
    const onAbort = () => {
        if (!child.pid || aborting) return;
        aborting = stopGroup(child.pid, closed, graceMs);
        aborting.catch(rejectStop);
    };
    try {
        if (child.pid) {
            const fd = openSync(marker, "wx", 0o600);
            ownsMarker = true;
            try {
                writeFileSync(fd, markerText(child.pid, readBootId()));
                fsyncSync(fd);
            } finally {
                closeSync(fd);
            }
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        child.stdin.end(briefText);
        const exit = await Promise.race([closed, stopFailure]);
        // A detached descendant may have closed stdio and outlived the leader.
        await aborting;
        canRemoveMarker = true;
        return { exit, stdout, stderr };
    } catch (error) {
        // A group that cannot be stopped is still running: keep its marker, and do not wait for it.
        if (error instanceof UnstoppableProcessError) throw error;
        if (child.pid) {
            signalGroup(child.pid, "SIGKILL");
            await closed;
        }
        canRemoveMarker = true;
        throw error;
    } finally {
        signal?.removeEventListener("abort", onAbort);
        if (ownsMarker && canRemoveMarker) unlinkIfPresent(marker);
    }
}

function readResult(file) {
    const fd = openSync(file, PRIVATE_READ);
    try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.size > OUTPUT_LIMIT) throw new Error("Invalid Tirion result file");
        const result = JSON.parse(readFileSync(fd, "utf8"));
        if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid Tirion result object");
        return result;
    } finally {
        closeSync(fd);
    }
}

function scrubUsage(value, clean) {
    if (typeof value === "string") return clean(value);
    if (Array.isArray(value)) return value.map((item) => scrubUsage(item, clean));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [clean(key), scrubUsage(item, clean)]));
}

function missingResultReason(exit, signal) {
    if (exit.spawnFailed) return "spawn_failed";
    if (signal?.aborted) return "aborted";
    return "missing_or_invalid_result";
}

async function collectRun({ workspace, briefText, resultFile, signal, log, config, scope, reader, graceMs = TERM_GRACE_MS }, argv, clean, redactions) {
    if (signal?.aborted) return { reason: "aborted_before_spawn" };
    let exit;
    let result;
    try {
        if ([argv.command, ...argv.args].some((value) => clean(value) !== value)) {
            throw new Error("Credentials are not permitted in Tirion arguments");
        }
        reapStaleTirion(workspace, log);
        const stateDir = join(workspace, ".nightshift");
        mkdirSync(stateDir, { mode: 0o2770, recursive: true });
        chmodSync(stateDir, 0o2770);
        const stdoutFile = `${resultFile}.stdout.log`;
        const stderrFile = `${resultFile}.stderr.log`;
        for (const file of [resultFile, stdoutFile, stderrFile]) unlinkIfPresent(file);
        writeTirionLog(config.dataDir, {
            event: "tirion_started", ...scope, model: clean(config.tirion.model), reasoning: clean(config.tirion.reasoning),
        }, clean);
        const run = await launch({
            ...argv, marker: pgidFile(workspace), briefText: clean(briefText), signal, env: appEnv(config.dataDir), graceMs, reader,
        });
        exit = run.exit;
        try {
            result = readResult(resultFile);
        } catch {
            // Do not forward parser or native I/O errors that can contain raw output.
        }
        const stdout = run.stdout();
        writeFileSync(stdoutFile, clean(stdout), { flag: "wx", mode: 0o600 });
        const stderr = run.stderr();
        writeFileSync(stderrFile, clean(stderr), { flag: "wx", mode: 0o600 });
        return { exit, result, stderr, reason: result ? undefined : missingResultReason(exit, signal) };
    } catch (error) {
        if (error instanceof UnstoppableProcessError) throw error;
        return { exit, result, reason: safeError(error, redactions) };
    }
}

export function tirionSessionTokens(session) {
    const fields = { in: session?.input_tokens, out: session?.output_tokens,
        cached: session?.cached_input_tokens, reasoning: session?.reasoning_output_tokens };
    return Object.fromEntries(Object.entries(fields).filter(([, count]) => Number.isFinite(count)));
}

// Append-only Tirion event log (state/logs/tirion.jsonl). Errors are swallowed: a log failure must never fail a step.
// Events skip the fsync, since there can be many: a killed process has already handed its lines to the OS.
function writeTirionLog(dataDir, entry, clean, { sync = true } = {}) {
    try {
        const file = join(dataDir, "state", "logs", "tirion.jsonl");
        // Scrub each string value and key, not the serialized line: a regex match inside JSON can swallow the closing quotes.
        const line = JSON.stringify(scrubUsage({ ts: new Date().toISOString(), ...entry }, clean));
        mkdirSync(dirname(file), { recursive: true });
        const fd = openSync(file, "a", 0o600);
        try {
            writeFileSync(fd, `${line}\n`);
            if (sync) fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
    } catch {
        // Intentionally ignored: see above.
    }
}

// Usage limits show in the error fields of a run, as a message or a reason. The final text is the model's own words and never counts.
const LIMIT_TEXT = /usage[ _-]?limit|rate[ _-]?limit|quota|too many requests|\b429\b|limit (?:reached|exceeded)/iu;
// A provider that answered with an error is service_down. A connection that failed is network.
const SERVICE_DOWN_TEXT = /overloaded|service unavailable|bad gateway|gateway timeout/iu;
const NETWORK_TEXT = /could not resolve|dns error|connection (?:refused|reset|closed|failed|timed out)|network is unreachable|network error|error sending request|stream disconnected/iu;
const OUTAGE_CATEGORIES = new Set(["transport", "network", "timeout", "overloaded"]);
const SETTLED_OUTCOMES = new Set(["recovered", "completed"]);
const TRUSTED_CLASSIFICATIONS = new Set(["success", "incomplete", "timed_out"]);
// An event is a failure when its name says error, retry, fail or recovery. A tool, job, subagent, permission, approval or
// assistant event never is, whatever its message says, and neither is a notice or a warning.
const FAILURE_EVENT = /error|retry|fail|recovery/iu;
const RETRY_EVENT = /retry|recovery/iu;
const IGNORED_PREFIX = /^(?:tool|job|subagent|permission|approval|assistant)/iu;
const IGNORED_EVENT = /notice|warning/iu;

const strings = (...values) => values.filter((value) => typeof value === "string");
const objectOrEmpty = (value) => (value !== null && typeof value === "object" ? value : {});
const eventNames = (event) => strings(event?.type, event?.kind);
const isFailureEvent = (event) => {
    const names = eventNames(event);
    const ignored = names.some((name) => IGNORED_PREFIX.test(name) || IGNORED_EVENT.test(name));
    return !ignored && names.some((name) => FAILURE_EVENT.test(name));
};
const isRetryEvent = (event) => eventNames(event).some((name) => RETRY_EVENT.test(name));
// The data of an event, or the payload of a session file. A body that is not an object, such as a string, has no fields to read.
const eventBody = (event) => objectOrEmpty(event?.data ?? event?.payload);

// While events arrive, only the last retry or recovery and the last other failure are kept. Those two decide the failure.
function keepFailure(kept, event) {
    if (!isFailureEvent(event)) return kept;
    return isRetryEvent(event) ? { ...kept, retry: event } : { ...kept, other: event };
}

// The reasons, categories and text of an error. A bare string is a reason.
function readRecord(value) {
    if (typeof value === "string") return { text: value, reasons: [value], categories: [] };
    const fields = objectOrEmpty(value);
    const reasons = strings(fields.reason, fields.last_reason);
    return {
        text: strings(...reasons, fields.category, fields.code, fields.message).join("\n"),
        reasons,
        categories: strings(fields.recovery?.last_failure?.category, fields.recovery?.cause?.category, fields.category),
    };
}

// A retry is open until its outcome or its recovery says it was settled. A settled retry never counts.
const isOpen = (body) => !SETTLED_OUTCOMES.has(body.outcome) && body.recovery?.state !== "recovered";

// The outage that a record names by its category, or by an idle timeout. Null when it names none.
function categoryOutage({ categories, reasons }) {
    const category = categories.find((name) => OUTAGE_CATEGORIES.has(name));
    if (category !== undefined) return category === "overloaded" ? "service_down" : "network";
    return reasons.includes("idle_timeout") ? "network" : null;
}

// The outage that the text of an error names. Null when it names none.
function textOutage({ text }) {
    if (SERVICE_DOWN_TEXT.test(text)) return "service_down";
    return NETWORK_TEXT.test(text) ? "network" : null;
}

// stderr counts only when the run wrote no result, or its result does not say that the run ended incomplete or timed out.
const stderrCounts = (result) => !result || !TRUSTED_CLASSIFICATIONS.has(result.exit_classification);

// The failure of a Tirion run that did not succeed: a usage limit, or an outage that a later try may outlast. Null otherwise.
// A limit outranks an outage. recovery_exhausted names no outage by itself: the check failed after one more request.
export function tirionFailure({ exit, result, stderr = "", events = [], aborted = false }) {
    if (aborted || (exit?.code === 0 && result?.exit_classification === "success")) return null;
    const { retry, other } = events.reduce((kept, event) => keepFailure(kept, event), {});
    const runError = readRecord(result?.error);
    const lastRecord = other ? readRecord(eventBody(other)) : null;
    const stderrRecord = stderrCounts(result) ? readRecord({ message: stderr }) : null;
    const openRetry = retry && isOpen(eventBody(retry)) ? readRecord(eventBody(retry)) : null;
    const records = [
        ...[result?.stop_reason, result?.outcome?.reason, result?.incomplete].map(readRecord),
        runError, openRetry, lastRecord, stderrRecord,
    ].filter(Boolean);
    if (records.some(({ text }) => LIMIT_TEXT.test(text))) return { kind: "limit", code: "usage_limit" };
    // The text of the error, the last other failure and stderr names an outage only when no record names one by its category or idle timeout.
    const textRecords = [runError, lastRecord, stderrRecord].filter(Boolean);
    const code = records.map(categoryOutage).find(Boolean) ?? textRecords.map(textOutage).find(Boolean);
    return code ? { kind: "outage", code } : null;
}

// Tirion's completed tool calls by kind. Only the tool names are counted: arguments and output never leave the harness.
const TOOL_KINDS = new Map([
    ...["read_slice", "grep", "glob", "list_dir", "read_file"].map((tool) => [tool, "read"]),
    ["shell", "command"],
    ...["apply_patch", "write_file", "edit"].map((tool) => [tool, "edit"]),
]);

function countAction(counts, { type, data }) {
    if (type === "tool_call_completed") counts[TOOL_KINDS.get(data?.tool_name) ?? "other"] += 1;
}

// The counts of a run's events, and the last retry and the last other failure among them. The events themselves are only written to the log.
function eventTally({ dataDir, scope, clean }) {
    const tally = { seen: 0, actions: { read: 0, command: 0, edit: 0, other: 0 }, failures: {} };
    const onEvent = (event) => {
        writeTirionLog(dataDir, { event: "tirion_event", ...scope, data: event }, clean, { sync: false });
        tally.seen += 1;
        countAction(tally.actions, event);
        tally.failures = keepFailure(tally.failures, event);
    };
    return { tally, onEvent };
}

export async function runTirion(input) {
    const { config, log, signal, card, job, attempt, step, project } = input;
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const argv = tirionArgv(input);
    const secrets = [config.token, config.githubToken, config.sonar?.token, ...environmentSecrets()]
        .filter((value) => typeof value === "string" && value.length > 0);
    // stdout is JSONL; secrets may appear escaped inside its JSON strings.
    const redactions = [...new Set(secrets.flatMap((text) => [text, JSON.stringify(text).slice(1, -1)]))]
        .sort((a, b) => b.length - a.length);
    const clean = (value) => typeof value === "string" ? safeText(value, redactions) : null;
    const scope = { card, job, attempt, step, session_alias: clean(input.alias), project };
    const { tally, onEvent } = eventTally({ dataDir: config.dataDir, scope, clean });
    const reader = createEventReader({ onEvent });
    const { exit, result, stderr, reason } = await collectRun({ ...input, scope, reader }, argv, clean, redactions);
    const { unparsed } = reader.end();
    const endedAt = new Date().toISOString();
    const rawClassification = result?.exit_classification;
    const exitClassification = clean(rawClassification);
    const ok = exit?.code === 0 && rawClassification === "success";
    const usage = {
        turn: scrubUsage(result?.usage?.turn ?? null, clean),
        session: scrubUsage(result?.usage?.session ?? null, clean),
    };
    const tokens = tirionSessionTokens(usage.session);
    const duration_ms = Math.round(performance.now() - started);
    const failure = tirionFailure({
        exit, result, stderr, events: Object.values(tally.failures), aborted: signal?.aborted ?? false,
    });
    // No events means the stdout was empty, so the counts are unknown rather than zero.
    const actions = tally.seen ? tally.actions : null;
    const finalText = clean(result?.final_text) ?? "";
    writeTirionLog(config.dataDir, {
        event: "tirion_finished", ...scope, duration_ms, exit_code: exit?.code ?? null, exit_classification: exitClassification,
        tokens, final_text: finalText.slice(0, 2000), unparsed_lines: unparsed,
    }, clean);
    try {
        log?.[ok ? "info" : "warn"]("tirion_run", {
            duration_ms, tokens: Object.keys(tokens).length ? tokens : undefined, model: clean(config.tirion.model),
            details: {
                exit_code: exit?.code ?? null, signal: exit?.signal ?? null, exit_classification: exitClassification,
                outcome_status: clean(result?.outcome?.status), aborted: signal?.aborted ?? false,
                provider_requests: Array.isArray(result?.provider_requests) ? result.provider_requests.length : null,
                reason,
            },
        });
    } catch {
        throw new Error("Unable to write Tirion run log");
    }
    return {
        ok, seconds: duration_ms / 1_000, finalText, usage, exitClassification, failure,
        sessionId: clean(input.alias), model: clean(config.tirion.model), startedAt, endedAt, actions,
    };
}
