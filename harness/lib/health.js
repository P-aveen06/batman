import { setTimeout as sleep } from "node:timers/promises";
import { trimBoardUrl } from "./config.js";
import { readModelConfig } from "./model.js";

const RETRY_DELAYS_MS = [1_000, 5_000];
const RECOVERY_INTERVAL_MS = 300_000;
const REQUEST_TIMEOUT_MS = 15_000;
// Lists of models that need a valid key and run no inference. OpenCode's public Go catalog needs no key, so its Console list is used.
const MODEL_LISTS = Object.freeze({
    opencode: "https://opencode.ai/console/api/v1/models",
    openai: "https://api.openai.com/v1/models",
});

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

// Only a project's GitHub check names a project, so the other failures keep their original shape.
function failure({ service, project }, status) {
    return project === undefined ? { service, status } : { service, status, project };
}

async function checkService(target, fetch, pause, signal) {
    if (!target.token) return failure(target, "missing_credential");
    for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const status = await probe(target, fetch, requestSignal(signal));
        signal.throwIfAborted();
        if (status === null) return null;
        const retry = status === "network_error" || status >= 500;
        if (!retry || attempt === RETRY_DELAYS_MS.length) return failure(target, status);
        await pause(RETRY_DELAYS_MS[attempt], undefined, { signal });
    }
}

function githubTarget(repo, project, token) {
    return {
        service: "github", project, token,
        url: `https://api.github.com/repos/${repo.split("/").map(encodeURIComponent).join("/")}`,
        validate: (data) => data?.permissions?.push === true ? null : "missing_push_permission",
    };
}

// One push check per listed project. Without a projects file, the one repo from HARNESS_REPO_URL.
function githubTargets({ repo, githubToken }, projects) {
    if (!projects?.ids) return [githubTarget(repo, undefined, githubToken)];
    return projects.ids.map((id) => githubTarget(projects.configFor(id).repo, id, githubToken));
}

export function createHealthCheck(config, { fetch = globalThis.fetch, pause = sleep, model = readModelConfig(), projects } = {}) {
    const { sonar } = config;
    const targets = [
        { service: "sonar", url: `${trimBoardUrl(sonar.baseUrl)}/api/authentication/validate`, token: sonar.token,
            validate: (data) => data?.valid === true ? null : "invalid_credentials" },
        ...githubTargets(config, projects),
        { service: model.provider, url: MODEL_LISTS[model.provider], token: model.apiKey,
            validate: (data) => data && typeof data === "object" && !Array.isArray(data) ? null : "invalid_response" },
    ];
    return async (signal) => (await Promise.all(targets.map((target) => checkService(target, fetch, pause, signal)))).filter(Boolean);
}

const sameFailure = (a, b) => a.service === b.service && a.status === b.status && a.project === b.project;

function healthChange(failures, previous, log) {
    const added = failures.filter((failure) => !previous?.some((old) => sameFailure(old, failure)));
    if (failures.length === previous?.length && added.length === 0) return null;
    for (const failure of added) log.error("health_check_failed", { details: failure });
    const healthy = failures.length === 0;
    if (healthy && previous?.length) log.info("health_check_recovered");
    return { healthy, failures };
}

// What the dispatcher may claim. A failure with no project stops every claim (all: false); otherwise only the
// failing projects are left out. A disk failure only reaches the board: the dispatcher checks the disk before a claim.
export function healthState(failures) {
    const projects = failures.filter(({ service }) => service !== "disk").map(({ project }) => project);
    return {
        all: projects.every((project) => project !== undefined),
        failed: [...new Set(projects.filter((project) => project !== undefined))],
    };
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
            setHealthy(healthState(failures));
            pending = change;
            previous = failures;
        }
        if (pending && await publish(report, pending, signal, log)) pending = undefined;
        await wait(failures.length ? RECOVERY_INTERVAL_MS : intervalMs);
    }
}
