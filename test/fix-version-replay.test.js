import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pickFix } from "../scanner/fix-version.js";
import { readLockfile } from "../scanner/lockfile.js";

const expected = {
    "single-direct": [["minimist@1.2.5", "upgrade", "1.2.6", "CRITICAL"]],
    "nested-transitive": [["minimist@1.2.5", "upgrade", "1.2.6", "CRITICAL"]],
    "multi-advisory": [["lodash@4.17.20", "upgrade", "4.18.0", "HIGH"]],
    "major-jump": [
        ["axios@0.21.0", "upgrade", "0.33.0", "HIGH"],
        ["follow-redirects@1.13.0", "upgrade", "1.16.0", "HIGH"],
    ],
    "no-fix": [["request@2.88.2", "no-fix", null, "MODERATE"]],
    malicious: [
        ["event-stream@3.3.6", "upgrade-major", "4.0.0", "CRITICAL"],
        ["flatmap-stream@0.1.1", "malicious", null, "CRITICAL"],
    ],
    "dev-filter": [["minimist@1.2.5", "upgrade", "1.2.6", "CRITICAL"]],
};

function replay(name) {
    const recorded = new URL(`./fixtures/osv/${name}.json`, import.meta.url);
    const lockfile = fileURLToPath(new URL(`./fixtures/lockfiles/${name}.json`, import.meta.url));
    const { querybatch, vulns } = JSON.parse(readFileSync(recorded, "utf8"));
    const packages = readLockfile(lockfile);

    assert.equal(querybatch.length, 1);
    const [{ results }] = querybatch;
    assert.equal(results.length, packages.length);
    return packages.map((pkg, index) => {
        const ids = results[index].vulns ?? [];
        return {
            label: `${pkg.name}@${pkg.version}`,
            result: pickFix(pkg, ids.map(({ id }) => vulns[id])),
            matched: ids.length > 0,
        };
    });
}

for (const [name, rows] of Object.entries(expected)) {
    test(`replays fix recommendations for ${name}`, () => {
        const actual = [];
        for (const { label, result, matched } of replay(name)) {
            const { status, upgradeTo, severity } = result;
            if (matched) {
                actual.push([label, status, upgradeTo, severity]);
            } else {
                assert.deepEqual(result, { status: "no-fix", upgradeTo: null, severity: null, advisories: [], unfixed: [] });
            }
        }
        assert.deepEqual(actual, rows);
    });
}

test("replays the unfixed advisory for request", () => {
    const [{ result }] = replay("no-fix");
    assert.deepEqual(result.unfixed, ["GHSA-p8p7-x288-28g6"]);
});

test("replays the individual installed-version fixes for lodash", () => {
    const [{ result }] = replay("multi-advisory");
    assert.deepEqual(result.advisories.map(({ id, fixed }) => [id, fixed]), [
        ["GHSA-29mw-wpgm-hmr9", "4.17.21"],
        ["GHSA-35jh-r3h4-6jhm", "4.17.21"],
        ["GHSA-r5fr-rjxr-66jc", "4.18.0"],
        ["GHSA-xxjr-mmjv-4gpg", "4.17.23"],
    ]);
});
