import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readLockfile } from "../scanner/lockfile.js";
import { createOsvClient } from "../scanner/osv-client.js";

function reply(status, body) {
    return { ok: status === 200, status, json: async () => body };
}

function replayFetch(name) {
    const path = new URL(`./fixtures/osv/${name}.json`, import.meta.url);
    const { querybatch, vulns } = JSON.parse(readFileSync(path, "utf8"));
    const queryBatches = [];
    const vulnPath = "/v1/vulns/";

    const fetch = async (url, { method, body }) => {
        const { pathname } = new URL(url);
        if (method === "POST" && pathname === "/v1/querybatch") {
            const index = queryBatches.length;
            queryBatches.push(JSON.parse(body).queries);
            assert.ok(index < querybatch.length, `No recorded querybatch response ${index + 1} for ${name}`);
            return reply(200, querybatch[index]);
        }
        if (method === "GET" && pathname.startsWith(vulnPath)) {
            const id = decodeURIComponent(pathname.slice(vulnPath.length));
            return Object.hasOwn(vulns, id) ? reply(200, vulns[id]) : reply(404);
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
    };
    return Object.assign(fetch, { queryBatches });
}

async function replayFixture(name) {
    const packages = readLockfile(new URL(`./fixtures/lockfiles/${name}.json`, import.meta.url));
    const fetch = replayFetch(name);
    const client = createOsvClient({ fetch, sleep: async () => {} });
    const results = await client.queryBatch(packages);
    for (const id of results.flatMap(({ vulnIds }) => vulnIds)) {
        const advisory = await client.getVuln(id);
        assert.ok(advisory.id === id || advisory.aliases?.includes(id), `Advisory must identify ${id}`);
        assert.ok(Array.isArray(advisory.affected), `Advisory ${id} must have an affected array`);
    }
    return { results, queryBatches: fetch.queryBatches };
}

function result(name, version, ...vulnIds) {
    return { name, version, vulnIds };
}

const minimistAdvisory = "GHSA-xvch-5gv4-984h";
const eventStreamAdvisory = "GHSA-mh6f-8j2x-4483";
const fixtures = {
    clean: [result("ms", "2.1.3")],
    "single-direct": [result("minimist", "1.2.5", minimistAdvisory)],
    "nested-transitive": [
        result("minimist", "1.2.5", minimistAdvisory),
        result("minimist", "1.2.8"),
        result("mkdirp", "0.5.5"),
    ],
    "duplicate-paths": [
        result("a", "1.0.0"),
        result("b", "1.0.0"),
        result("minimist", "1.2.5", minimistAdvisory),
    ],
    "multi-advisory": [
        result("lodash", "4.17.20", "GHSA-29mw-wpgm-hmr9", "GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc", "GHSA-xxjr-mmjv-4gpg"),
    ],
    "no-fix": [result("request", "2.88.2", "GHSA-p8p7-x288-28g6")],
    malicious: [
        result("event-stream", "3.3.6", eventStreamAdvisory),
        result("flatmap-stream", "0.1.1", "GHSA-9x64-5r7x-2q53", eventStreamAdvisory, "MAL-2025-20690"),
    ],
    "dev-filter": [result("minimist", "1.2.5", minimistAdvisory)],
};

for (const [name, expected] of Object.entries(fixtures)) {
    test(`replays recorded OSV responses for ${name}`, async () => {
        const { results, queryBatches } = await replayFixture(name);
        assert.deepEqual(results, expected);
        if (name === "duplicate-paths") {
            assert.equal(queryBatches.length, 1);
            assert.deepEqual(queryBatches[0].filter((query) => query.package.name === "minimist"), [
                { package: { name: "minimist", ecosystem: "npm" }, version: "1.2.5" },
            ]);
        }
    });
}

test("replays recorded OSV responses for major-jump", async () => {
    const { results } = await replayFixture("major-jump");
    assert.deepEqual(results.map(({ name, version, vulnIds }) => [name, version, vulnIds.length]), [
        ["axios", "0.21.0", 25],
        ["follow-redirects", "1.13.0", 5],
    ]);
    const [axios, followRedirects] = results;
    assert.ok(axios.vulnIds.includes("GHSA-4w2v-q235-vp99"));
    assert.ok(followRedirects.vulnIds.includes("GHSA-74fj-2j2h-c42q"));
});
