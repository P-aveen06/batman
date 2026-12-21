import { setTimeout as sleep } from "node:timers/promises";
import { trimBoardUrl } from "./config.js";
import { readModelConfig } from "./model.js";

const RETRY_DELAYS_MS = [1_000, 5_000];
const RECOVERY_INTERVAL_MS = 300_000;
const REQUEST_TIMEOUT_MS = 15_000;

function requestSignal(shutdown) {
    return AbortSignal.any([shutdown, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
}

async function probe({ url, token, validate }, fetch, signal) {
    let response;
    try {
        response = await fetch(url, {
            method: "GET", redirect: "manual", signal,
            headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
        });
        if (response.status !== 200) {
            await response.body?.cancel().catch(() => {});
            return response.status;
        }
        return validate(await response.json());
    } catch (error) {
        return error instanceof SyntaxError ? "invalid_response" : "network_error";
    }
}

async function checkService(target, fetch, pause, signal) {
    const { service, token } = target;
    if (!token) return { service, status: "missing_credential" };
    for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const status = await probe(target, fetch, requestSignal(signal));
        signal.throwIfAborted();
        if (status === null) return null;
        const retry = status === "network_error" || status >= 500;
        if (!retry || attempt === RETRY_DELAYS_MS.length) return { service, status };
        await pause(RETRY_DELAYS_MS[attempt], undefined, { signal });
    }
}

export function createHealthCheck(config, { fetch = globalThis.fetch, pause = sleep, openCode = readModelConfig() } = {}) {
    const { sonar, repo, githubToken } = config;
    const targets = [
        { service: "sonar", url: `${trimBoardUrl(sonar.baseUrl)}/api/authentication/validate`, token: sonar.token,
            validate: (data) => data?.valid === true ? null : "invalid_credentials" },
        { service: "github", url: `https://api.github.com/repos/${repo.split("/").map(encodeURIComponent).join("/")}`, token: githubToken,
            validate: (data) => data?.permissions?.push === true ? null : "missing_push_permission" },
        // Unlike the public Go catalog, the Console model list requires authentication and runs no inference.
        { service: "opencode", url: "https://opencode.ai/console/api/v1/models", token: openCode.apiKey,
            validate: (data) => data && typeof data === "object" && !Array.isArray(data) ? null : "invalid_response" },
    ];
    return async (signal) => (await Promise.all(targets.map((target) => checkService(target, fetch, pause, signal)))).filter(Boolean);
}

function healthChange(failures, previous, log) {
    const added = failures.filter(({ service, status }) =>
        !previous?.some((failure) => service === failure.service && status === failure.status));
    if (failures.length === previous?.length && added.length === 0) return null;
    for (const failure of added) log.error("health_check_failed", { details: failure });
    const healthy = failures.length === 0;
    if (healthy && previous?.length) log.info("health_check_recovered");
    return { healthy, failures };
}

async function publish(report, pending, signal, log) {
    try {
        await report(pending, requestSignal(signal));
        return true;
    } catch {
        if (!signal.aborted) log.warn("recovery", { details: { reason: "health_report_failed" } });
        return false;
    }
}

export async function monitorHealth({ check, report, log, intervalMs, wait, signal, setHealthy }) {
    let previous;
    let pending;
    while (!signal.aborted) {
        const failures = await check(signal);
        if (signal.aborted) return;
        const change = healthChange(failures, previous, log);
        if (change) {
            setHealthy(change.healthy);
            pending = change;
            previous = failures;
        }
        if (pending && await publish(report, pending, signal, log)) pending = undefined;
        await wait(failures.length ? RECOVERY_INTERVAL_MS : intervalMs);
    }
}
