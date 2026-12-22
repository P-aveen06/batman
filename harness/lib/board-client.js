import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_RETRY_DELAYS_MS, environmentSecrets, safeText, trimBoardUrl } from "./config.js";

export class BoardError extends Error {
    constructor(status, message) {
        super(status === undefined ? message : `Board HTTP ${status}: ${message}`);
        this.name = "BoardError";
        this.status = status;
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
    if (response.status >= 500) throw new BoardError(response.status, "Server error");
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const message = typeof body?.error === "string" ? safeText(body.error, secrets) : "Request rejected";
        throw new BoardError(response.status, message);
    }
    return response.json();
}

const TASKS_TIMEOUT_MS = 10_000;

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
    boardUrl, token, fetch = globalThis.fetch, sleep = delay,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS, log,
}) {
    const base = trimBoardUrl(boardUrl);
    const prefix = `${base}/api/harness`;
    const secrets = [token, ...environmentSecrets()];

    async function send(url, options) {
        try {
            const response = await fetch(url, options);
            // Release unused response bodies before retrying; never include them in an error.
            if (response.status >= 500 || response.status === 409) await response.body?.cancel().catch(() => {});
            return await readResponse(response, secrets);
        } catch (error) {
            if (error instanceof BoardError) throw error;
            throw new BoardError(undefined, "Board request failed");
        }
    }

    async function post(route, body, epoch, signal) {
        const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
        if (epoch !== undefined) headers["X-Lease-Epoch"] = epoch;
        const options = { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal };
        for (let attempt = 0; ; attempt++) {
            try {
                return await send(prefix + route, options);
            } catch (error) {
                if (signal?.aborted || error.status < 500 || attempt >= retryDelaysMs.length) throw error;
                log?.warn("recovery", { details: { reason: "board_retry", status: error.status, retry: attempt + 1 } });
                if (signal) await sleep(retryDelaysMs[attempt], undefined, { signal });
                else await sleep(retryDelaysMs[attempt]);
            }
        }
    }

    async function tasks(signal) {
        const timeout = AbortSignal.timeout(TASKS_TIMEOUT_MS);
        // Public and unauthenticated: no token, and one attempt only.
        const options = { method: "GET", redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout };
        return flattenTasks(await send(`${base}/api/tasks`, options));
    }

    const task = (id, epoch, route, body) => post(`/tasks/${encodeURIComponent(id)}/${route}`, body, epoch);
    return {
        tasks,
        claim: (holder, projects) => post("/claim", projects === undefined || projects === null ? { holder } : { holder, projects }),
        health: (body, signal) => post("/health", body, undefined, signal),
        heartbeat: (id, epoch) => task(id, epoch, "heartbeat", {}),
        result: (id, epoch, body) => task(id, epoch, "result", body),
        event: (id, epoch, body) => task(id, epoch, "events", body),
        saveAcceptanceChecks: (id, epoch, checks, key) => task(id, epoch, "acceptance-checks", {
            acceptance_checks: checks, idempotency_key: key,
        }),
    };
}
