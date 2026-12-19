// v1 dependency scanner, slice 2: query OSV.dev for npm advisories.
import { setTimeout } from "node:timers/promises";

const queryBatchPath = "/v1/querybatch";
const maxPageRounds = 50;

function compareStrings(left, right) {
    if (left === right) {
        return 0;
    }
    return left < right ? -1 : 1;
}

async function fetchAttempt(fetch, url, path, init) {
    let response;
    try {
        response = await fetch(url, init);
    } catch (error) {
        return { error };
    }

    if (response.ok) {
        return { response };
    }
    const { status } = response;
    const error = new Error(`OSV.dev returned HTTP ${status} for ${path}.`);
    if (status !== 429 && (status < 500 || status >= 600)) {
        throw error;
    }
    return { error };
}

function uniquePackages(packages) {
    const unique = new Map();
    for (const { name, version } of packages) {
        const key = JSON.stringify([name, version]);
        if (!unique.has(key)) {
            unique.set(key, { name, version, vulnIds: new Set() });
        }
    }
    return [...unique.values()];
}

function collectPage(pending, results) {
    if (!Array.isArray(results) || results.length !== pending.length) {
        throw new Error("OSV.dev returned an unexpected number of querybatch results.");
    }

    const next = [];
    for (const [index, { entry, query }] of pending.entries()) {
        const { vulns = [], next_page_token: token } = results[index];
        for (const { id } of vulns) {
            entry.vulnIds.add(id);
        }
        if (token) {
            next.push({ entry, query: { ...query, page_token: token } });
        }
    }
    return next;
}

async function queryChunk(request, entries) {
    let pending = entries.map((entry) => ({
        entry,
        query: { package: { name: entry.name, ecosystem: "npm" }, version: entry.version },
    }));

    for (let round = 0; round < maxPageRounds; round++) {
        const { results } = await request(queryBatchPath, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ queries: pending.map(({ query }) => query) }),
        });
        pending = collectPage(pending, results);
        if (pending.length === 0) {
            return;
        }
    }
    throw new Error(`OSV.dev querybatch pagination exceeded ${maxPageRounds} rounds.`);
}

export function createOsvClient({
    fetch = globalThis.fetch,
    baseUrl = "https://api.osv.dev",
    timeoutMs = 15000,
    retries = 2,
    retryDelayMs = 500,
    sleep = setTimeout,
    batchSize = 1000,
} = {}) {
    if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new RangeError("OSV batchSize must be a positive integer.");
    }
    const cache = new Map();

    async function request(path, init) {
        const maxAttempts = retries + 1;
        let cause;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (attempt > 1) {
                await sleep(retryDelayMs * 2 ** (attempt - 2));
            }
            const { response, error } = await fetchAttempt(fetch, `${baseUrl}${path}`, path, {
                ...init,
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (response) {
                return response.json();
            }
            cause = error;
        }
        throw new Error(`OSV.dev could not be reached after ${maxAttempts} attempts.`, { cause });
    }

    async function queryBatch(packages) {
        const entries = uniquePackages(packages);
        for (let start = 0; start < entries.length; start += batchSize) {
            await queryChunk(request, entries.slice(start, start + batchSize));
        }
        return entries.map(({ name, version, vulnIds }) => ({ name, version, vulnIds: [...vulnIds].sort(compareStrings) }));
    }

    function getVuln(id) {
        if (!cache.has(id)) {
            const pending = request(`/v1/vulns/${encodeURIComponent(id)}`, { method: "GET" })
                .catch((error) => {
                    cache.delete(id);
                    throw error;
                });
            cache.set(id, pending);
        }
        return cache.get(id);
    }

    return { queryBatch, getVuln };
}
