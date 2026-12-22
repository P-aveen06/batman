import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const RETRY_DELAYS = [5_000, 20_000, 60_000];
const ISSUE_PAGE_SIZE = 100;
const MAX_ISSUE_PAGES = 5;
// Per-PR file endpoints can return 404 for a few seconds right after a PR analysis while Sonar indexes the PR's files.
const PR_FILE_ENDPOINTS = new Set(["api/sources/lines", "api/duplications/show", "api/measures/component_tree"]);

function projectStatus(data) {
    const { status, conditions } = data?.projectStatus ?? data ?? {};
    return { status, conditions: Array.isArray(conditions) ? conditions : [] };
}

function errorFor(endpoint, reason, { status, failureKind = null } = {}) {
    const error = new Error(`Sonar ${endpoint}: ${reason}`);
    error.status = status;
    error.failureKind = failureKind;
    error.source = "sonar";
    return error;
}

async function requestAttempt(fetch, url, headers, retryNotFound) {
    const signal = AbortSignal.timeout(30_000);
    let response;
    try {
        response = await fetch(url.href, { method: "GET", headers, redirect: "error", signal });
    } catch {
        return { reason: "network error", retry: true, transient: true };
    }
    const status = Number.isInteger(response.status) ? response.status : 0;
    if (!response.ok) {
        const unavailable = status === 429 || (status >= 500 && status < 600);
        return { reason: `HTTP ${status}`, status, retry: unavailable || (retryNotFound && status === 404), transient: unavailable };
    }
    try {
        return { data: await response.json() };
    } catch (error) {
        if (signal.aborted || error instanceof TypeError || error?.name === "TimeoutError") {
            return { reason: `network error reading HTTP ${status}`, retry: true, transient: true };
        }
        return { reason: `invalid JSON (HTTP ${status})`, retry: false };
    }
}

function requestUrl(baseUrl, endpoint, params) {
    try {
        const url = new URL(baseUrl);
        if (url.pathname.endsWith("/")) {
            url.pathname += endpoint;
        } else {
            url.pathname += `/${endpoint}`;
        }
        url.search = "";
        url.hash = "";
        for (const [name, value] of Object.entries(params)) {
            if (value !== null && value !== undefined) {
                url.searchParams.set(name, value);
            }
        }
        return url;
    } catch {
        throw errorFor(endpoint, "invalid URL");
    }
}

function hasMoreIssues(data, page, count) {
    const pageSize = Number(data.paging?.pageSize ?? data.ps) || ISSUE_PAGE_SIZE;
    const total = data.paging?.total ?? data.total;
    return count > 0 && (total === undefined ? count >= pageSize : page * pageSize < total);
}

function addByKey(target, values) {
    for (const value of values) {
        if (value?.key === undefined || !target.has(value.key)) {
            target.set(value?.key ?? Symbol(), value);
        }
    }
}

async function readIssues(get, projectKey, pr) {
    const issues = new Map();
    const rules = new Map();
    let first;
    for (let page = 1; page <= MAX_ISSUE_PAGES; page++) {
        const data = await get("api/issues/search", {
            componentKeys: projectKey, pullRequest: pr, resolved: false, ps: ISSUE_PAGE_SIZE, additionalFields: "rules", p: page,
        }) ?? {};
        first ??= data;
        const pageIssues = data.issues ?? [];
        addByKey(issues, pageIssues);
        addByKey(rules, data.rules ?? []);
        if (!hasMoreIssues(data, page, pageIssues.length)) {
            break;
        }
    }
    return { ...first, issues: [...issues.values()], rules: [...rules.values()] };
}

export function createSonarClient({
    baseUrl = "https://sonarqube.us", token, organization, projectKey, fetch = globalThis.fetch, sleep = setTimeout,
} = {}) {
    const auth = token?.trim();
    const headers = auth ? { Authorization: `Bearer ${auth}` } : {};

    async function get(endpoint, params) {
        const url = requestUrl(baseUrl, endpoint, params);
        const retryNotFound = PR_FILE_ENDPOINTS.has(endpoint);
        for (let retry = 0; ; retry++) {
            const { data, reason, status, retry: retryable, transient } = await requestAttempt(fetch, url, headers, retryNotFound);
            if (!reason) {
                return data;
            }
            if (!retryable || retry >= RETRY_DELAYS.length) {
                throw errorFor(endpoint, reason, { status, failureKind: transient ? "transient" : null });
            }
            await sleep(RETRY_DELAYS[retry]);
        }
    }

    return {
        async gate(pr) {
            return projectStatus(await get("api/qualitygates/project_status", { projectKey, pullRequest: pr }));
        },
        // Without a pull request, Sonar reads the gate of the project's main branch: the only branch the Free plan analyses.
        async projectGate() {
            return projectStatus(await get("api/qualitygates/project_status", { projectKey }));
        },
        issues: (pr) => readIssues(get, projectKey, pr),
        hotspots: (pr) => get("api/hotspots/search", { projectKey, pullRequest: pr, status: "TO_REVIEW" }),
        hotspot: (key) => get("api/hotspots/show", { hotspot: key }),
        measures: (pr) => get("api/measures/component_tree", {
            component: projectKey, pullRequest: pr, qualifiers: "FIL",
            metricKeys: "new_coverage,new_uncovered_lines,new_duplicated_lines",
        }),
        sourceLines: (key, pr) => get("api/sources/lines", { key, pullRequest: pr }),
        duplications: (key, pr) => get("api/duplications/show", { key, pullRequest: pr }),
        rule: (key) => get("api/rules/show", { key, organization }),
    };
}

const componentFixture = (kind) => kind === "lines" || kind === "dups";

function keyedFilename(kind, key, legacy = false) {
    if (!["lines", "dups", "hotspot", "rule"].includes(kind) || typeof key !== "string" || !key) {
        throw new Error("Invalid Sonar fixture kind or key.");
    }
    let suffix = componentFixture(kind) ? key.replaceAll("/", "_") : key;
    if (kind === "rule" || (componentFixture(kind) && !legacy)) {
        suffix = suffix.replaceAll(":", "_");
    }
    if (suffix.includes("/") || suffix.includes("\\") || suffix.includes("\0")) {
        throw new Error("Invalid Sonar fixture key.");
    }
    return `${kind}-${suffix}.json`;
}

export const sonarFilename = (kind, key) => keyedFilename(kind, key);

export function createReplaySonarClient(dir) {
    const fixtureDir = typeof dir === "string" ? dir : dir?.fixtureDir;
    const read = (file) => readFile(join(fixtureDir, file), "utf8");

    async function load(kind, key) {
        const file = key === undefined ? `${kind}.json` : sonarFilename(kind, key);
        try {
            const contents = await read(file).catch((error) => {
                if (error.code === "ENOENT" && componentFixture(kind) && key?.includes(":")) {
                    return read(keyedFilename(kind, key, true));
                }
                throw error;
            });
            return JSON.parse(contents);
        } catch (error) {
            const reason = error instanceof SyntaxError ? "invalid fixture JSON" : "unable to read fixture";
            throw errorFor(kind, reason);
        }
    }

    return {
        async gate() {
            return projectStatus(await load("gate"));
        },
        issues: () => load("issues"),
        hotspots: () => load("hotspots"),
        hotspot: (key) => load("hotspot", key),
        measures: () => load("measures"),
        sourceLines: (key) => load("lines", key),
        duplications: (key) => load("dups", key),
        rule: (key) => load("rule", key),
    };
}
