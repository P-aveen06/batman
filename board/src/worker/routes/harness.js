import * as db from "../db.js";
import { JOBS, OUTCOMES, jobResult } from "../rules.js";
import {
    HttpError, MAX_WRITE_ATTEMPTS, conflict, json, nonBlank, notFound, oneLine, optional,
    positiveInteger, readInput, text, writeConflict,
} from "../http.js";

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

const healthServices = new Set(["sonar", "github", "opencode"]);
const healthStatuses = new Set(["invalid_credentials", "missing_credential", "missing_push_permission", "invalid_response", "network_error"]);

function validFailure(failure) {
    const { service, status } = failure ?? {};
    return healthServices.has(service) && (healthStatuses.has(status) || (Number.isInteger(status) && status >= 201 && status < 600));
}

function validFailures(failures) {
    return Array.isArray(failures) && failures.length <= healthServices.size && failures.every(validFailure) &&
        new Set(failures.map(({ service }) => service)).size === failures.length;
}

async function health({ request, database, now }) {
    const { healthy, failures } = await readInput(request, { healthy: (value) => typeof value === "boolean", failures: validFailures });
    if (healthy !== (failures.length === 0)) throw new HttpError(400, "Invalid health status");
    return json(await db.saveHarnessHealth(database, now, failures.map(({ service, status }) => ({ service, status }))));
}

async function claim(context) {
    const { request, database, now } = context;
    const { holder } = await readInput(request, { holder: nonBlank });
    const claimed = await db.claimTask(database, holder, now, leaseExpiry(context), context.config.serialPipeline);
    return claimed ? json(claimed) : new Response(null, { status: 204 });
}

async function heartbeat(context, id) {
    const { request, database, now } = context;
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

const resultFields = {
    job: (value) => JOBS.includes(value),
    outcome: (value) => OUTCOMES.includes(value),
    remarks: optional(text),
    branch: optional(text),
    pr_url: optional(text),
    pr_number: optional(positiveInteger),
    idempotency_key: nonBlank,
};

function resultEvent(task, change, input) {
    const { job, outcome, idempotency_key, ...metadata } = input;
    const kind = job === "ship" && outcome === "done" && change.column === "in_pr" ? "pr_opened" : change.kind;
    return {
        actor: "harness", kind, summary: `${job}: ${outcome}`,
        details: { job, outcome, from: task.column, to: change.column, ...metadata }, idempotency_key,
    };
}

async function applyResult({ database, now, request }, id, input, task) {
    const lease = await db.activeLease(database, id, now, leaseEpoch(request));
    if (!lease || lease.job !== input.job) {
        // A parallel replay can win and release the lease between our reads.
        const saved = await db.getEventByKey(database, input.idempotency_key);
        if (saved) return saved;
        throw leaseConflict();
    }
    const change = jobResult(task, input.job, input.outcome);
    if (change.error) throw new HttpError(change.status, change.error);
    let needsYouReason = null;
    if (change.run_status === "needs_you") {
        needsYouReason = input.outcome === "red" ? "Retry limit reached" : input.remarks?.trim() || null;
    }
    const saved = await db.commitTransition(database, task, change, resultEvent(task, change, input), {
        now, lease, metadata: input, needsYouReason,
    });
    return saved.event;
}

async function result(context, id) {
    const { request, database } = context;
    const input = await readInput(request, resultFields);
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

export const harnessRoutes = [
    ["POST", /^\/api\/harness\/health$/, health],
    ["POST", /^\/api\/harness\/claim$/, claim],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/heartbeat$/, heartbeat],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/events$/, appendEvent],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/acceptance-checks$/, acceptanceChecks],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/result$/, result],
];
