import { JOBS, OUTCOMES, jobResult } from "../rules.js";
import * as db from "../db.js";
import { claimWork } from "../db-claim.js";
import { applyStatus } from "../db-status.js";
import { projectExists, saveGate } from "../db-projects.js";
import { saveSession } from "../db-sessions.js";
import { touch } from "../db-spans.js";
import { getTask } from "../db.js";
import {
    HttpError, MAX_WRITE_ATTEMPTS, conflict, json, nonBlank, notFound, oneLine, optional,
    positiveInteger, readInput, text, writeConflict,
} from "../http.js";
import {
    WAIT_CODES, blockerInput, isoValue, limited, normalizeBlocker, oneOf, optionalNullable, slug, waitInput,
} from "../validate.js";
import { canonicalIso } from "../time.js";

const leaseConflict = () => conflict("No matching live lease for this task");
const leaseEpoch = (request) => request.headers.get("X-Lease-Epoch");

function requireEpoch(request) {
    const epoch = leaseEpoch(request);
    if (!epoch) throw leaseConflict();
    return epoch;
}

export function authorize(request, token) {
    if (!token || request.headers.get("Authorization") !== `Bearer ${token}`) {
        throw new HttpError(401, "Unauthorized");
    }
}

function leaseExpiry({ clock, config }) {
    return new Date(clock.getTime() + config.leaseMinutes * 60_000).toISOString();
}

const healthServices = new Set(["sonar", "github", "opencode", "openai", "disk"]);
const healthStatuses = new Set(["invalid_credentials", "missing_credential", "missing_push_permission", "invalid_response", "network_error"]);

const MAX_FAILURES = 50;

function validFailure(failure) {
    const { service, status, project } = failure ?? {};
    // Disk is a machine-wide check: only "low_space", and never with a project.
    if (service === "disk") return status === "low_space" && project == null;
    return healthServices.has(service) && (healthStatuses.has(status) || (Number.isInteger(status) && status >= 201 && status < 600)) &&
        (project == null || slug(40)(project));
}

// A failure is unique by service and project; a failure without a project is unique by service alone.
const failureKey = ({ service, project }) => `${service}/${project ?? ""}`;

function validFailures(failures) {
    return Array.isArray(failures) && failures.length <= MAX_FAILURES && failures.every(validFailure) &&
        new Set(failures.map(failureKey)).size === failures.length;
}

// The project is stored only when the harness sent one, so the old shape stays unchanged.
function storedFailure({ service, status, project }) {
    return project == null ? { service, status } : { service, status, project };
}

async function health({ request, database, now }) {
    const { healthy, failures } = await readInput(request, { healthy: (value) => typeof value === "boolean", failures: validFailures });
    if (healthy !== (failures.length === 0)) throw new HttpError(400, "Invalid health status");
    await touch(database, now);
    return json(await db.saveHarnessHealth(database, now, failures.map(storedFailure)));
}

const projectList = (value) => Array.isArray(value) && value.length >= 1 && value.length <= 50 &&
    value.every(nonBlank);

async function claim(context) {
    const { request, config } = context;
    const { holder, projects } = await readInput(request, { holder: nonBlank, projects: optional(projectList) });
    const claimed = await claimWork(context, {
        holder, projects: projects ?? ["todo-app"], serial: config.serialPipeline, leaseMinutes: config.leaseMinutes,
    });
    return claimed ? json(claimed) : new Response(null, { status: 204 });
}

async function heartbeat(context, id) {
    const { request, database, now } = context;
    await touch(database, now);
    const updated = await db.heartbeat(database, id, now, leaseExpiry(context), requireEpoch(request));
    if (!updated) throw leaseConflict();
    return json(updated);
}

async function appendEvent({ request, database, now }, id) {
    const entry = await readInput(request, {
        kind: nonBlank, summary: nonBlank, idempotency_key: nonBlank, actor: nonBlank,
        details: () => true,
    });
    const existing = await db.getEventByKey(database, entry.idempotency_key);
    if (existing) return json(existing);
    const epoch = requireEpoch(request);
    const lease = await db.activeLease(database, id, now, epoch);
    const saved = lease
        ? await db.appendEvent(database, id, now, { ...entry, summary: oneLine(entry.summary) }, epoch)
        : await db.getEventByKey(database, entry.idempotency_key);
    if (saved) return json(saved);
    if (!lease && !await db.getTask(database, id)) throw notFound();
    throw leaseConflict();
}

async function acceptanceChecks({ request, database, now }, id) {
    const input = await readInput(request, { acceptance_checks: Array.isArray, idempotency_key: nonBlank });
    const epoch = requireEpoch(request);
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
        const lease = await db.activeLease(database, id, now, epoch);
        if (lease?.job !== "build") throw leaseConflict();
        const task = await db.getTask(database, id);
        if (!task) throw leaseConflict();
        if (task.attempt !== 1) throw conflict("Acceptance checks are frozen after attempt 1");
        const saved = await db.saveAcceptanceChecks(database, task, input, now, epoch);
        if (saved?.task) return json(saved.task);
        if (saved) throw conflict("Idempotency key already used");
    }
    throw writeConflict();
}

const RESULT_FIELDS = {
    job: oneOf(JOBS),
    outcome: oneOf(OUTCOMES),
    remarks: optional(text),
    branch: optional(text),
    pr_url: optional(text),
    pr_number: optional(positiveInteger),
    idempotency_key: nonBlank,
    blocker: optional(blockerInput),
    gate: optional(oneOf(["passed", "failed"])),
    wait: optional(waitInput),
};

function resultEvent(task, change, input) {
    const { job, outcome, idempotency_key, ...metadata } = input;
    const kind = job === "ship" && outcome === "done" && change.column === "in_pr" ? "pr_opened" : change.kind;
    return {
        actor: "harness", kind, summary: `${job}: ${outcome}`,
        details: { job, outcome, from: task.column, to: change.column, ...metadata, attempt: task.attempt }, idempotency_key,
    };
}

// The wait and blocker inputs are stored in canonical form.
function resultInput(input) {
    if ((input.outcome === "waiting") !== (input.wait !== undefined)) {
        throw new HttpError(400, "wait goes with outcome waiting");
    }
    const normalized = { ...input };
    if (input.blocker) normalized.blocker = normalizeBlocker(input.blocker);
    if (input.wait) normalized.wait = { code: input.wait.code, resume_at: canonicalIso(input.wait.resume_at) };
    return normalized;
}

async function applyResult({ database, now, request }, id, input, task) {
    const lease = await db.activeLease(database, id, now, leaseEpoch(request));
    if (!lease || lease.job !== input.job) {
        // A parallel replay can win and release the lease between our reads.
        const saved = await db.getEventByKey(database, input.idempotency_key);
        if (saved) return saved;
        throw leaseConflict();
    }
    const change = jobResult(task, input.job, input.outcome, input);
    if (change.error) throw new HttpError(change.status, change.error);
    const saved = await db.commitTransition(database, task, change, resultEvent(task, change, input), {
        now, lease, metadata: input,
    });
    return saved.event;
}

async function result(context, id) {
    const { request, database } = context;
    const input = resultInput(await readInput(request, RESULT_FIELDS));
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
        const existing = await db.getEventByKey(database, input.idempotency_key);
        if (existing) return json(existing);
        const task = await db.getTask(database, id);
        if (!task) throw notFound();
        const saved = await applyResult(context, id, input, task);
        if (saved) return json(saved);
    }
    throw writeConflict();
}

async function status(context) {
    const { request, database, now } = context;
    const input = await readInput(request, {
        state: oneOf(["running", "waiting"]),
        code: (value) => value === undefined || WAIT_CODES.includes(value),
        resume_at: optional(isoValue),
        since: optional(isoValue),
        detail: optional(limited(2000)),
    });
    if (input.state === "waiting" && input.code === undefined) throw new HttpError(400, "Invalid code");
    await applyStatus(database, now, input);
    return json({ ok: true });
}

const GATE_FIELDS = {
    target: oneOf(["integration", "main"]),
    status: oneOf(["passed", "failed", "none"]),
    checked_at: isoValue,
    commit: optional(optionalNullable(limited(200))),
    url: optional(optionalNullable(limited(2000))),
    merges: optional(optionalNullable((value) => Number.isSafeInteger(value) && value >= 0)),
    conditions: optional(conditionList),
};

const conditionValue = (value) => value === null || typeof value === "number" || limited(200)(value);

function conditionList(value) {
    return Array.isArray(value) && value.length <= 50 && value.every((item) => item && typeof item === "object" &&
        limited(100)(item.metric) && conditionValue(item.actual) && conditionValue(item.threshold) &&
        typeof item.ok === "boolean");
}

async function gate(context, id) {
    const { request, database } = context;
    const input = await readInput(request, GATE_FIELDS);
    if (!await projectExists(database, id)) throw notFound("Project not found");
    const stored = {
        status: input.status,
        checked_at: canonicalIso(input.checked_at),
        commit: input.commit ?? null,
        url: input.url ?? null,
        merges: input.merges ?? null,
        conditions: input.conditions ?? [],
    };
    return json(await saveGate(database, id, input.target, stored));
}

const TOKEN_FIELDS = ["input", "cached", "output", "reasoning"];
const ACTION_FIELDS = ["read", "command", "edit", "other"];
const countsOf = (fields) => (value) => value === undefined || value === null || (
    typeof value === "object" && fields.every((field) => Number.isSafeInteger(value[field]) && value[field] >= 0)
);

const SESSION_FIELDS = {
    session_id: boundedId,
    attempt: positiveInteger,
    purpose: oneOf(["write", "fix"]),
    model: optional(optionalNullable(limited(200))),
    started_at: isoValue,
    ended_at: optional(isoValue),
    result: optional(oneOf(["completed", "interrupted", "failed", "timed_out"])),
    tokens: countsOf(TOKEN_FIELDS),
    estimated_usd: optional(optionalNullable((value) => typeof value === "number" && value >= 0)),
    actions: countsOf(ACTION_FIELDS),
    files_changed: optional(optionalNullable((value) => Number.isSafeInteger(value) && value >= 0)),
    summary: optional(optionalNullable(limited(2000))),
};

function boundedId(value) {
    return nonBlank(value) && value.length <= 200;
}

async function sessions(context, id) {
    const { request, database } = context;
    const input = await readInput(request, SESSION_FIELDS);
    const task = await getTask(database, id);
    if (!task) throw notFound();
    const saved = await saveSession(database, task, input);
    return json(saved);
}

export const harnessRoutes = [
    ["POST", /^\/api\/harness\/health$/, health],
    ["POST", /^\/api\/harness\/claim$/, claim],
    ["POST", /^\/api\/harness\/status$/, status],
    ["POST", /^\/api\/harness\/projects\/([^/]+)\/gate$/, gate],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/heartbeat$/, heartbeat],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/events$/, appendEvent],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/acceptance-checks$/, acceptanceChecks],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/result$/, result],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/sessions$/, sessions],
];
