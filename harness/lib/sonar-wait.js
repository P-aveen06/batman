import { setTimeout as delay } from "node:timers/promises";

const RETRY = Symbol("retry on the next poll");
const LIST = "api/project_pull_requests/list";
const CE = "api/ce/component";

export class AnalysisTimeoutError extends Error {
    constructor(timeoutMs) {
        super(`Timed out after ${timeoutMs} ms waiting for Sonar analysis of the PR head`);
        this.name = "AnalysisTimeoutError";
    }
}

function analysisUrl(baseUrl, endpoint, params) {
    try {
        const url = new URL(baseUrl);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error();
        url.pathname = `${url.pathname.replace(/(?<!\/)\/+$/u, "")}/${endpoint}`;
        url.search = new URLSearchParams(params);
        url.hash = "";
        return url.href;
    } catch {
        throw new Error("Invalid Sonar API URL");
    }
}

async function request({ fetch, url, endpoint, headers, signal, log }) {
    function retry(status) {
        log?.warn("recovery", { details: { reason: "sonar_poll_retry", endpoint, status } });
        return RETRY;
    }
    let response;
    try {
        response = await fetch(url, { method: "GET", headers: { ...headers }, redirect: "error", signal });
    } catch {
        signal.throwIfAborted();
        return retry();
    }
    signal.throwIfAborted();
    const { status } = response;
    if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (status === 404) return null;
        if (status === 429 || (status >= 500 && status < 600)) return retry(status);
        const error = new Error(`Sonar ${endpoint}: HTTP ${status}`);
        error.status = status;
        throw error;
    }
    try {
        return await response.json();
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof SyntaxError) throw new Error(`Sonar ${endpoint}: invalid JSON (HTTP ${status})`);
        return retry(status);
    }
}

function matchPull(list, pr, sha) {
    return Array.isArray(list?.pullRequests) && list.pullRequests.some((entry) => {
        const status = entry?.status?.qualityGateStatus;
        return String(entry?.key) === String(pr) && entry?.commit?.sha === sha && typeof status === "string" && status.length > 0;
    });
}

// check(signal) returns undefined to keep polling; any other value ends the wait and is returned.
async function poll({ read, pr, sha, intervalMs, sleep, clock, remaining, signal, check }) {
    for (;;) {
        remaining();
        const nextPoll = clock() + intervalMs;
        const list = await read(LIST);
        remaining();
        if (matchPull(list, pr, sha)) return undefined;

        // A missing list/entry is not proof that analysis is missing: CE can pin it to the exact revision.
        if (list !== RETRY) {
            const ce = await read(CE);
            remaining();
            if (ce?.current?.status === "SUCCESS" && ce.current.revision === sha) return undefined;
        }
        if (check) {
            const outcome = await check(signal);
            if (outcome !== undefined) return outcome;
        }
        await sleep(Math.min(remaining(), Math.max(0, nextPoll - clock())), { signal });
    }
}

const defaultSleep = (ms, { signal }) => delay(ms, undefined, { signal });

export async function waitForAnalysis({
    sonarFetch = globalThis.fetch, token, projectKey, pr, sha, intervalMs = 30_000, timeoutMs = 1_800_000,
    sleep = defaultSleep, clock = () => performance.now(), log, baseUrl = "https://sonarqube.us", signal, check,
}) {
    signal?.throwIfAborted();
    if (typeof sha !== "string" || !sha) throw new TypeError("A Sonar analysis revision is required");
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647 || !Number.isFinite(intervalMs) || intervalMs < 0) {
        throw new RangeError("Invalid Sonar polling interval or timeout");
    }
    const timeout = new AnalysisTimeoutError(timeoutMs);
    const deadline = clock() + timeoutMs;
    const wallDeadline = performance.now() + timeoutMs;
    const controller = new AbortController();
    const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    active.throwIfAborted();
    const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
    const onAbort = Promise.withResolvers();
    const abort = () => onAbort.reject(active.reason);
    active.addEventListener("abort", abort, { once: true });

    function remaining() {
        active.throwIfAborted();
        const ms = deadline - clock();
        if (ms <= 0 || performance.now() >= wallDeadline) throw timeout;
        return ms;
    }

    try {
        const auth = token?.trim();
        const headers = auth ? { Authorization: `Bearer ${auth}` } : {};
        const urls = {
            [LIST]: analysisUrl(baseUrl, LIST, { project: projectKey }),
            [CE]: analysisUrl(baseUrl, CE, { component: projectKey, pullRequest: pr }),
        };
        if (auth && Object.values(urls).some((url) => url.includes(auth) || url.includes(encodeURIComponent(auth)))) {
            throw new Error("Credential is not permitted in the Sonar API URL");
        }
        const read = (endpoint) => request({ fetch: sonarFetch, url: urls[endpoint], endpoint, headers, signal: active, log });
        return await Promise.race([onAbort.promise, poll({ read, pr, sha, intervalMs, sleep, clock, remaining, signal: active, check })]);
    } finally {
        clearTimeout(timer);
        active.removeEventListener("abort", abort);
    }
}

const SETTLED_GATES = new Set(["OK", "WARN", "ERROR"]);

// NONE, any other status and a missing gate are not a verdict yet: Sonar has not computed the gate.
export function isSettledGate(gate) {
    return SETTLED_GATES.has(gate?.status);
}

async function readUntilSettled({ read, signal, sleep, clock, intervalMs, deadline }) {
    for (;;) {
        signal?.throwIfAborted();
        const gate = await read();
        signal?.throwIfAborted();
        if (isSettledGate(gate) || clock() >= deadline) return gate;
        await sleep(Math.min(intervalMs, deadline - clock()), { signal });
    }
}

// Reads the gate every intervalMs until Sonar computes it, for at most timeoutMs, and returns the last gate read.
// An abort ends the wait at once with the abort reason, even while a read is still in flight.
export async function settledGate({
    read, signal, sleep = defaultSleep, clock = () => performance.now(), intervalMs = 15_000, timeoutMs = 300_000,
}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(intervalMs) || intervalMs < 0) {
        throw new RangeError("Invalid Sonar gate polling interval or timeout");
    }
    const deadline = clock() + timeoutMs;
    const aborted = Promise.withResolvers();
    const abort = () => aborted.reject(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    try {
        return await Promise.race([aborted.promise, readUntilSettled({ read, signal, sleep, clock, intervalMs, deadline })]);
    } finally {
        signal?.removeEventListener("abort", abort);
    }
}
