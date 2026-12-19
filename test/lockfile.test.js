import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseLockfile, readLockfile } from "../scanner/lockfile.js";

function fixturePath(file) {
    return fileURLToPath(new URL(`./fixtures/lockfiles/${file}`, import.meta.url));
}

function dependency(name, version, direct, paths = [`node_modules/${name}`]) {
    return { name, version, direct, paths };
}

const fixtures = {
    "clean.json": [dependency("ms", "2.1.3", true)],
    "single-direct.json": [dependency("minimist", "1.2.5", true)],
    "nested-transitive.json": [
        dependency("minimist", "1.2.5", false, ["node_modules/mkdirp/node_modules/minimist"]),
        dependency("minimist", "1.2.8", true),
        dependency("mkdirp", "0.5.5", true),
    ],
    "duplicate-paths.json": [
        dependency("a", "1.0.0", true),
        dependency("b", "1.0.0", true),
        dependency("minimist", "1.2.5", false, [
            "node_modules/a/node_modules/minimist",
            "node_modules/b/node_modules/minimist",
        ]),
    ],
    "multi-advisory.json": [dependency("lodash", "4.17.20", true)],
    "major-jump.json": [
        dependency("axios", "0.21.0", true),
        dependency("follow-redirects", "1.13.0", false),
    ],
    "no-fix.json": [dependency("request", "2.88.2", true)],
    "malicious.json": [
        dependency("event-stream", "3.3.6", true),
        dependency("flatmap-stream", "0.1.1", false),
    ],
    "dev-filter.json": [dependency("minimist", "1.2.5", false)],
};

for (const [file, expected] of Object.entries(fixtures)) {
    test(`reads ${file}`, () => {
        assert.deepEqual(readLockfile(fixturePath(file)), expected);
    });
}

const legacyLockfileError = /version 1 \(npm 6 or older\)\. Regenerate it with npm 7 or newer/i;

test("rejects the v1 fixture with regeneration guidance", () => {
    assert.throws(() => readLockfile(fixturePath("lockfile-v1.json")), legacyLockfileError);
    assert.throws(() => parseLockfile({ lockfileVersion: 1, packages: {} }), legacyLockfileError);
});

test("rejects a missing or invalid packages map with regeneration guidance", () => {
    for (const packages of [undefined, null, []]) {
        assert.throws(() => parseLockfile({ lockfileVersion: 3, packages }), legacyLockfileError);
    }
});

test("rejects unsupported lockfile versions by name", () => {
    for (const [version, label] of [[4, "4"], ["3", '"3"'], [{ toString: null }, '{"toString":null}']]) {
        assert.throws(() => parseLockfile({ lockfileVersion: version, packages: {} }), {
            message: `Unsupported lockfileVersion: ${label}. Expected 2 or 3.`,
        });
    }
});

test("uses only the packages map in v2 and skips linked and workspace entries", () => {
    const result = parseLockfile({
        lockfileVersion: 2,
        dependencies: { legacy: { version: "1.0.0" } },
        packages: {
            "": { dependencies: { "@example/scoped": "1.0.0" } },
            "packages/foo": { version: "1.0.0" },
            "node_modules/foo": { link: true, resolved: "packages/foo" },
            "node_modules/@example/scoped": { version: "1.0.0" },
        },
    }, { warn: assert.fail });
    assert.deepEqual(result, [dependency("@example/scoped", "1.0.0", true)]);
});

test("warns once with the package path when its version is missing", () => {
    const warnings = [];
    const result = parseLockfile({
        lockfileVersion: 3,
        packages: { "node_modules/missing": {} },
    }, { warn: (message) => warnings.push(message) });
    assert.deepEqual(result, []);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes("node_modules/missing"));
});

test("warns and skips empty and non-string versions", () => {
    const warnings = [];
    const result = parseLockfile({
        lockfileVersion: 3,
        packages: {
            "node_modules/empty": { version: "" },
            "node_modules/number": { version: 42 },
        },
    }, { warn: (message) => warnings.push(message) });
    assert.deepEqual(result, []);
    assert.equal(warnings.length, 2);
    assert.ok(warnings[0].includes("node_modules/empty"));
    assert.ok(warnings[1].includes("node_modules/number"));
});

test("groups direct and transitive copies and sorts their paths", () => {
    const result = parseLockfile({
        lockfileVersion: 3,
        packages: {
            "": { dependencies: { minimist: "1.2.5" } },
            "node_modules/b/node_modules/minimist": { version: "1.2.5" },
            "node_modules/minimist": { version: "1.2.5" },
            "node_modules/a/node_modules/minimist": { version: "1.2.5" },
        },
    });
    assert.deepEqual(result, [dependency("minimist", "1.2.5", true, [
        "node_modules/a/node_modules/minimist",
        "node_modules/b/node_modules/minimist",
        "node_modules/minimist",
    ])]);
});

test("defaults to no direct dependencies when the root or its dependencies are missing", () => {
    for (const root of [{}, { "": { name: "project" } }]) {
        const result = parseLockfile({
            lockfileVersion: 3,
            packages: { ...root, "node_modules/toString": { version: "1.0.0" } },
        });
        assert.deepEqual(result, [dependency("toString", "1.0.0", false)]);
    }
});

test("names the missing file and preserves the read error", () => {
    const path = fixturePath("does-not-exist.json");
    assert.throws(() => readLockfile(path), (error) => {
        assert.ok(error.message.includes(path));
        assert.match(error.message, /could not be read/);
        assert.equal(error.cause.code, "ENOENT");
        return true;
    });
});

test("names the invalid JSON file and preserves the parse error", () => {
    const path = fixturePath("invalid-json.txt");
    assert.throws(() => readLockfile(path), (error) => {
        assert.ok(error.message.includes(path));
        assert.match(error.message, /is not valid JSON/);
        assert.ok(error.cause instanceof SyntaxError);
        return true;
    });
});

test("reads core and memory from the repository lockfile", () => {
    const path = fileURLToPath(new URL("../package-lock.json", import.meta.url));
    const packages = readLockfile(path);
    assert.ok(packages.some(({ name, version, direct }) => name === "@future-agi/omega-core"
        && version === "1.4.2" && direct === true));
    assert.ok(packages.some(({ name, version, direct }) => name === "@future-agi/omega-memory"
        && version === "1.4.2" && direct === false));
    assert.ok(packages.some(({ name, direct }) => name === "semver" && direct === true));
});
