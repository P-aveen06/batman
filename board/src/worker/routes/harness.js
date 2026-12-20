import * as db from "../db.js";
import { JOBS, OUTCOMES, jobResult } from "../rules.js";
import {
    HttpError, MAX_WRITE_ATTEMPTS, conflict, json, nonBlank, notFound, oneLine, optional,
    positiveInteger, readInput, text, writeConflict,
} from "../http.js";

const leaseConflict = () => conflict("No matching live lease for this task");
const leaseEpoch = (request) => request.headers.get("X-Lease-Epoch");

export function authorize(request, token) {
    if (!token || request.headers.get("Authorization") !== `Bearer ${token}`) {
        throw new HttpError(401, "Unauthorized");
    }
}

function leaseExpiry({ clock, config }) {
    return new Date(clock.getTime() + config.leaseMinutes * 60_000).toISOString();
}

async function claim(context) {
    const { request, database, now } = context;
    const { holder } = await readInput(request, { holder: nonBlank });
    const claimed = await db.claimTask(database, holder, now, leaseExpiry(context));
    return claimed ? json(claimed) : new Response(null, { status: 204 });
}

async function heartbeat(context, id) {
    const { request, database, now } = context;
    const updated = await db.heartbeat(database, id, now, leaseExpiry(context), leaseEpoch(request));
    if (!updated) throw leaseConflict();
    return json(updated);
}

async function appendEvent({ request, database, now }, id) {
    const entry = await readInput(request, {
        kind: nonBlank, summary: nonBlank, idempotency_key: nonBlank, actor: nonBlank,
        details: () => true,
    });
    const epoch = leaseEpoch(request);
    const saved = await db.appendEvent(database, id, now, { ...entry, summary: oneLine(entry.summary) }, epoch);
    if (!saved) throw (epoch === null ? notFound() : leaseConflict());
    return json(saved);
}

const encoder = new TextEncoder();

function validCheck(check) {
    return check !== null && typeof check === "object" && !Array.isArray(check)
        && encoder.encode(JSON.stringify(check)).byteLength <= 2048;
}

async function acceptanceChecks({ request, database, now }, id) {
    const epoch = leaseEpoch(request);
    if (!epoch) throw leaseConflict();
    const { checks, idempotency_key } = await readInput(request, {
        checks: (value) => Array.isArray(value) && value.length <= 20 && value.every(validCheck),
        idempotency_key: nonBlank,
    });
    const kind = "acceptance_checks";
    const saved = await db.saveAcceptanceChecks(database, id, now, epoch, checks, {
        actor: "harness", kind, summary: `Planner set ${checks.length} acceptance checks`, idempotency_key,
    });
    if (!saved) throw leaseConflict();
    if (saved.task_id !== id || saved.kind !== kind) throw conflict("Idempotency key already used for another event");
    return json(saved);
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
    const saved = await db.commitTransition(database, task, change, resultEvent(task, change, input), {
        now, lease, metadata: input,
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
    ["POST", /^\/api\/harness\/claim$/, claim],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/heartbeat$/, heartbeat],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/events$/, appendEvent],
    ["PUT", /^\/api\/harness\/tasks\/([^/]+)\/acceptance-checks$/, acceptanceChecks],
    ["POST", /^\/api\/harness\/tasks\/([^/]+)\/result$/, result],
];
