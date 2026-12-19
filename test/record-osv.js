// Record fixture responses from the real OSV API. Run by hand; not part of npm test.
import { mkdirSync, writeFileSync } from "node:fs";
import { readLockfile } from "../scanner/lockfile.js";
import { createOsvClient } from "../scanner/osv-client.js";

const fixtureNames = [
    "clean",
    "single-direct",
    "nested-transitive",
    "duplicate-paths",
    "multi-advisory",
    "major-jump",
    "no-fix",
    "malicious",
    "dev-filter",
];

function recordFetch(recording) {
    return async (url, init) => {
        const response = await globalThis.fetch(url, init);
        if (!response.ok) {
            return response;
        }
        return {
            ok: response.ok,
            status: response.status,
            async json() {
                const body = await response.json();
                if (init.method === "POST") {
                    recording.querybatch.push(body);
                } else {
                    const { pathname } = new URL(url);
                    const id = decodeURIComponent(pathname.slice("/v1/vulns/".length));
                    recording.vulns[id] = body;
                }
                return body;
            },
        };
    };
}

async function recordFixture(fixtureName) {
    const packages = readLockfile(new URL(`./fixtures/lockfiles/${fixtureName}.json`, import.meta.url));
    const recording = { recordedAt: new Date().toISOString(), querybatch: [], vulns: Object.create(null) };
    const client = createOsvClient({ fetch: recordFetch(recording) });
    const results = await client.queryBatch(packages);
    const ids = new Set(results.flatMap(({ vulnIds }) => vulnIds));
    for (const id of ids) {
        await client.getVuln(id);
    }

    const path = new URL(`./fixtures/osv/${fixtureName}.json`, import.meta.url);
    writeFileSync(path, `${JSON.stringify(recording, null, 2)}\n`);
    const advisories = results.map(({ name, version, vulnIds }) => `${name}@${version}: ${vulnIds.join(", ") || "none"}`);
    console.log(`${fixtureName}: ${packages.length} packages; ${advisories.join("; ")}`);
}

mkdirSync(new URL("./fixtures/osv/", import.meta.url), { recursive: true });
for (const name of fixtureNames) {
    await recordFixture(name);
}
