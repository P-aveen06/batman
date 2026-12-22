import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_RETRY_DELAYS_MS, environmentSecrets, safeText, trimBoardUrl } from "./config.js";
import { createContact } from "./contact.js";

export class BoardError extends Error {
    constructor(status, message, failureKind = null) {
        super(status === undefined ? message : `Board HTTP ${status}: ${message}`);
        this.name = "BoardError";
        this.status = status;
        this.failureKind = failureKind;
        this.source = "board";
    }
}

export class LeaseLostError extends BoardError {
    constructor() {
        super(409, "Lease lost");
        this.name = "LeaseLostError";
    }
}

export function idempotencyKey({ card, threadId, step, kind }) {
    return `card-${typeof card === "object" ? card.id : card}:${threadId}:${step}:${kind}`;
}

async function readResponse(response, secrets) {
    if (response.status === 204) return null;
    if (response.status === 409) throw new LeaseLostError();
    if (response.status >= 500) throw new BoardError(response.status, "Server error", "transient");
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const message = typeof body?.error === "string" ? safeText(body.error, secrets) : "Request rejected";
        throw new BoardError(response.status, message);
    }
    return response.json();
}

const TASKS_TIMEOUT_MS = 10_000;
const POST_TIMEOUT_MS = 30_000;
// The monitor beats every minute and skips a beat while one is pending, so a heartbeat retries once, soon.
const HEARTBEAT = Object.freeze({ timeoutMs: 20_000, retryDelays: Object.freeze([5_000]) });

const isCard = (card) => card !== null && typeof card === "object" && ["number", "string"].includes(typeof card.id);

function flattenTasks(body) {
    const isColumns = body !== null && typeof body === "object" && !Array.isArray(body);
    const columns = isColumns ? Object.values(body) : [];
    if (!isColumns || !columns.every((cards) => Array.isArray(cards) && cards.every(isCard))) {
        throw new BoardError(undefined, "Unexpected task list");
    }
    return columns.flat();
}

export function createBoardClient({
    boardUrl, token, fetch = globalThis.fetch, sleep = delay, timeoutSignal = (ms) => AbortSignal.timeout(ms),
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS, log, contact = createContact(),
}) {
    const base = trimBoardUrl(boardUrl);
    const prefix = `${base}/api/harness`;
    const secrets = [token, ...environmentSecrets()];

    async function send(url, options) {
        let response;
        try {
            response = await fetch(url, options);
        } catch {
            contact.missed();
            throw new BoardError(undefined, "Board request failed", "transient");
        }
        contact.answered();
        try {
            // Release unused response bodies before retrying; never include them in an error.
            if (response.status >= 500 || response.status === 409) await response.body?.cancel().catch(() => {});
            return await readResponse(response, secrets);
        } catch (error) {
            if (error instanceof BoardError) throw error;
            throw new BoardError(undefined, "Board request failed", "transient");
        }
    }

    // Each attempt has its own timeout. A timeout is a network failure, so it is retried; a caller's abort is not.
    function attemptSignal(timeoutMs, signal) {
        const timeout = timeoutSignal(timeoutMs);
        return signal ? AbortSignal.any([timeout, signal]) : timeout;
    }

    async function post(route, body, epoch, signal, { timeoutMs = POST_TIMEOUT_MS, retryDelays = retryDelaysMs } = {}) {
        const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
        if (epoch !== undefined) headers["X-Lease-Epoch"] = epoch;
        for (let attempt = 0; ; attempt++) {
            const options = { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: attemptSignal(timeoutMs, signal) };
            try {
                return await send(prefix + route, options);
            } catch (error) {
                if (signal?.aborted || error.status < 500 || attempt >= retryDelays.length) throw error;
                log?.warn("recovery", { details: { reason: "board_retry", status: error.status, retry: attempt + 1 } });
                if (signal) await sleep(retryDelays[attempt], undefined, { signal });
                else await sleep(retryDelays[attempt]);
            }
        }
    }

    async function tasks(signal) {
        const timeout = timeoutSignal(TASKS_TIMEOUT_MS);
        // Public and unauthenticated: no token, and one attempt only.
        const options = { method: "GET", redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout };
        return flattenTasks(await send(`${base}/api/tasks`, options));
    }

    const task = (id, epoch, route, body, policy) => post(`/tasks/${encodeURIComponent(id)}/${route}`, body, epoch, undefined, policy);
    return {
        tasks,
        claim: (holder, projects) => post("/claim", projects === undefined || projects === null ? { holder } : { holder, projects }),
        health: (body, signal) => post("/health", body, undefined, signal),
        // One attempt only: a status that is not sent now is replaced by the next one.
        status: (body, signal) => post("/status", body, undefined, signal, { retryDelays: [] }),
        lostContact: contact.take,
        heartbeat: (id, epoch) => task(id, epoch, "heartbeat", {}, HEARTBEAT),
        result: (id, epoch, body) => task(id, epoch, "result", body),
        event: (id, epoch, body) => task(id, epoch, "events", body),
        session: (id, epoch, body) => task(id, epoch, "sessions", body),
        gate: (projectId, body, signal) => post(`/projects/${encodeURIComponent(projectId)}/gate`, body, undefined, signal),
        saveAcceptanceChecks: (id, epoch, checks, key) => task(id, epoch, "acceptance-checks", {
            acceptance_checks: checks, idempotency_key: key,
        }),
    };
}
