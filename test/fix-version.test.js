import assert from "node:assert/strict";
import { test } from "node:test";
import { pickFix } from "../scanner/fix-version.js";

function advisory(id, ranges, { name = "pkg", versions, severity, summary, aliases } = {}) {
    return {
        id,
        affected: [{ package: { ecosystem: "npm", name }, ranges, versions }],
        database_specific: { severity },
        summary,
        aliases,
    };
}

function range(...events) {
    return { type: "SEMVER", events };
}

function interval(introduced, fixed) {
    return range({ introduced }, { fixed });
}

function pick(advisories, version = "1.0.0") {
    return pickFix({ name: "pkg", version, direct: true }, advisories);
}

test("picks an upgrade within the installed major", () => {
    assert.deepEqual(pick([advisory("OSV-A", [interval("0", "1.1.0")])]), {
        status: "upgrade",
        upgradeTo: "1.1.0",
        severity: null,
        advisories: [{
            id: "OSV-A", aliases: [], summary: null, severity: null, fixed: "1.1.0",
            url: "https://osv.dev/vulnerability/OSV-A",
        }],
        unfixed: [],
    });
});

test("flags a fix in a newer major", () => {
    const { status, upgradeTo } = pick([advisory("OSV-A", [interval("0", "2.0.0")])]);
    assert.equal(status, "upgrade-major");
    assert.equal(upgradeTo, "2.0.0");
});

test("sorts out-of-order ECOSYSTEM events by semver", () => {
    const events = [{ fixed: "1.10.0" }, { introduced: "1.9.0" }, { fixed: "1.2.0" }, { introduced: "0" }];
    const { status, upgradeTo } = pick([advisory("OSV-A", [{ type: "ECOSYSTEM", events }])], "1.9.0");
    assert.equal(status, "upgrade");
    assert.equal(upgradeTo, "1.10.0");
});

test("flags an invalid range event while preserving advisory metadata", () => {
    const invalidRanges = [
        interval("1.0.0", "not-a-version"),
        interval("0", "0"),
        range({ introduced: "0" }, { last_affected: null }),
        { type: "ECOSYSTEM", events: [{ introduced: 0 }] },
    ];
    for (const invalid of invalidRanges) {
        const item = advisory("OSV-A", [invalid], { severity: "high", summary: "Invalid range" });
        assert.deepEqual(pick([item]), {
            status: "needs-review",
            upgradeTo: null,
            severity: "HIGH",
            advisories: [{
                id: "OSV-A", aliases: [], summary: "Invalid range", severity: "HIGH", fixed: null,
                url: "https://osv.dev/vulnerability/OSV-A",
            }],
            unfixed: ["OSV-A"],
        });
    }
});

test("a valid advisory cannot override an invalid matching entry", () => {
    const invalid = advisory("OSV-A", [interval("0", "1.1.0")]);
    invalid.affected.push(...advisory("OSV-A", [interval("0", "not-a-version")]).affected);
    const valid = advisory("OSV-B", [interval("0", "1.2.0")], { severity: "critical" });
    const result = pick([valid, invalid]);
    assert.equal(result.status, "needs-review");
    assert.equal(result.upgradeTo, null);
    assert.equal(result.severity, "CRITICAL");
    assert.deepEqual(result.advisories.map(({ id, fixed }) => [id, fixed]), [["OSV-A", null], ["OSV-B", "1.2.0"]]);
    assert.deepEqual(result.unfixed, ["OSV-A"]);
});

test("reports the lowest installed fix across overlapping ranges, then checks the candidate", () => {
    const ranges = [interval("0", "1.3.0"), interval("1.0.0", "1.1.0")];
    const result = pick([advisory("OSV-A", ranges)]);
    assert.equal(result.advisories[0].fixed, "1.1.0");
    assert.equal(result.status, "upgrade");
    assert.equal(result.upgradeTo, "1.3.0");
});

test("last_affected is inclusive and does not provide a fix", () => {
    const advisories = [advisory("OSV-A", [range({ introduced: "0" }, { last_affected: "1.0.0" },
        { introduced: "1.2.0" }, { fixed: "1.3.0" })])];
    const atEnd = pick(advisories);
    assert.equal(atEnd.status, "no-fix");
    assert.equal(atEnd.upgradeTo, null);
    assert.deepEqual(atEnd.unfixed, ["OSV-A"]);

    const afterEnd = pick(advisories, "1.0.1");
    assert.equal(afterEnd.status, "needs-review");
    assert.equal(afterEnd.upgradeTo, null);
});

test("an open-ended range prevents a fix even when an overlapping range has one", () => {
    const open = range({ introduced: "0" });
    const fixed = interval("0", "1.1.0");
    for (const ranges of [[open], [fixed, open]]) {
        const result = pick([advisory("OSV-A", ranges)]);
        assert.equal(result.status, "no-fix");
        assert.equal(result.upgradeTo, null);
        assert.equal(result.advisories[0].fixed, null);
    }
});

test("uses an explicit versions list when only unsupported ranges are present", () => {
    const git = { type: "GIT", events: [{ introduced: "0" }, { fixed: "not-semver" }] };
    for (const ranges of [undefined, [git]]) {
        const advisories = [advisory("OSV-A", ranges, { versions: ["1.0.0"] })];
        assert.equal(pick(advisories).status, "no-fix");
        assert.equal(pick(advisories, "1.0.0+build").status, "needs-review");
    }
});

test("uses the range instead of the explicit versions list on the same entry", () => {
    const advisories = [advisory("OSV-A", [interval("0", "2.0.0")], { versions: ["1.0.0", "2.0.0"] })];
    const { status, upgradeTo } = pick(advisories);
    assert.equal(status, "upgrade-major");
    assert.equal(upgradeTo, "2.0.0");
    assert.equal(pick(advisories, "2.0.0").status, "needs-review");
});

test("an explicit match on a separate entry can rule out an advisory fix", () => {
    const item = advisory("OSV-A", [interval("0", "2.0.0")]);
    item.affected.push({ package: { ecosystem: "npm", name: "pkg" }, versions: ["1.0.0"] });
    assert.equal(pick([item]).status, "no-fix");
});

test("orders pre-release fixes before the matching stable release", () => {
    const beta = advisory("OSV-A", [interval("2.0.0-beta.1", "2.0.0-beta.3")]);
    const stable = advisory("OSV-B", [interval("2.0.0-beta.1", "2.0.0")]);
    const { status, upgradeTo } = pick([beta], "2.0.0-beta.1");
    assert.equal(status, "upgrade");
    assert.equal(upgradeTo, "2.0.0-beta.3");
    assert.equal(pick([stable, beta], "2.0.0-beta.1").upgradeTo, "2.0.0");
});

test("raises a candidate affected by a later interval in another advisory", () => {
    const a = advisory("OSV-A", [interval("0", "1.2.0")]);
    const b = advisory("OSV-B", [range({ introduced: "0" }, { fixed: "1.1.0" },
        { introduced: "1.2.0" }, { fixed: "1.3.0" })]);
    const { status, upgradeTo } = pick([a, b]);
    assert.equal(status, "upgrade");
    assert.equal(upgradeTo, "1.3.0");
});

test("does not recommend a candidate that enters an interval without a fix", () => {
    const a = advisory("OSV-A", [interval("0", "1.2.0")]);
    const b = advisory("OSV-B", [range({ introduced: "0" }, { fixed: "1.1.0" }, { introduced: "1.2.0" })]);
    const { status, upgradeTo, unfixed } = pick([a, b]);
    assert.equal(status, "needs-review");
    assert.equal(upgradeTo, null);
    assert.deepEqual(unfixed, []);
});

test("closes a fixed interval before opening the next one at the same version", () => {
    const spans = range({ introduced: "0" }, { introduced: "1.1.0" },
        { fixed: "1.1.0" }, { fixed: "1.2.0" });
    const result = pick([advisory("OSV-A", [spans])]);
    assert.equal(result.advisories[0].fixed, "1.1.0");
    assert.equal(result.upgradeTo, "1.2.0");
});

test("stops a cascade that still moves on the tenth round", () => {
    const start = advisory("OSV-A", [interval("0", "1.0.2")]);
    const chain = Array.from({ length: 12 }, (_, index) => interval(`1.0.${index}`, `1.0.${index + 1}`));
    const beforeLimit = pick([start, advisory("OSV-B", chain.slice(0, 11))]);
    assert.equal(beforeLimit.status, "upgrade");
    assert.equal(beforeLimit.upgradeTo, "1.0.11");

    const atLimit = pick([start, advisory("OSV-B", chain)]);
    assert.equal(atLimit.status, "needs-review");
    assert.equal(atLimit.upgradeTo, null);
});

test("returns a partial fix without checking unfixed advisories against the candidate", () => {
    const fixable = advisory("OSV-Z", [interval("0", "2.0.0")]);
    const noFix = range({ introduced: "0" });
    const result = pick([fixable, advisory("OSV-B", [noFix]), advisory("OSV-A", [noFix])]);
    assert.equal(result.status, "partial-fix");
    assert.equal(result.upgradeTo, "2.0.0");
    assert.deepEqual(result.unfixed, ["OSV-A", "OSV-B"]);
});

test("malicious wins over fixes and mismatched advisories", () => {
    const fixable = advisory("OSV-A", [interval("0", "1.1.0")]);
    const malicious = advisory("MAL-2025-1", [range({ introduced: "0" })]);
    const mismatch = advisory("OSV-B", [interval("0", "1.1.0")], { name: "different" });
    const result = pick([fixable, malicious, mismatch]);
    assert.equal(result.status, "malicious");
    assert.equal(result.upgradeTo, null);
    assert.deepEqual(result.unfixed, ["MAL-2025-1", "OSV-B"]);
    assert.equal(result.advisories.find(({ id }) => id === "OSV-A").fixed, "1.1.0");
});

test("flags an advisory that only names a different package", () => {
    const result = pick([advisory("OSV-A", [interval("0", "1.1.0")], { name: "different" })]);
    assert.equal(result.status, "needs-review");
    assert.equal(result.upgradeTo, null);
    assert.deepEqual(result.unfixed, ["OSV-A"]);
});

test("flags an invalid installed version while preserving advisory metadata", () => {
    const item = advisory("OSV-A", [interval("0", "1.1.0")], { severity: "high" });
    for (const version of ["latest", "1.0", "^1.0.0", null, 1]) {
        const result = pick([item], version);
        assert.equal(result.status, "needs-review");
        assert.equal(result.upgradeTo, null);
        assert.equal(result.severity, "HIGH");
        assert.equal(result.advisories[0].fixed, null);
    }
});

test("ignores affected entries for other ecosystems and npm names", () => {
    const item = advisory("OSV-A", [interval("0", "1.1.0")]);
    item.affected.push(
        { package: { ecosystem: "PyPI", name: "pkg" }, ranges: [range({ introduced: "0" })] },
        { package: { ecosystem: "npm", name: "pkg-es" }, versions: ["1.0.0"] },
    );
    const { status, upgradeTo } = pick([item]);
    assert.equal(status, "upgrade");
    assert.equal(upgradeTo, "1.1.0");
});

test("normalizes severity, selects the highest, and sorts advisory summaries by ID", () => {
    const ranges = [interval("0", "1.1.0")];
    const items = [
        advisory("OSV-F", ranges, { severity: "unknown", summary: 42 }),
        advisory("OSV-E", ranges),
        advisory("OSV-D", ranges, { severity: "low" }),
        advisory("OSV-C", ranges, { severity: "moderate" }),
        advisory("OSV-B", ranges, { severity: "critical", summary: "Example", aliases: ["CVE-2025-1234"] }),
        advisory("OSV-A", ranges, { severity: "High" }),
    ];
    const result = pick(items);
    assert.equal(result.severity, "CRITICAL");
    assert.equal(pick(items.filter(({ id }) => id !== "OSV-B")).severity, "HIGH");
    assert.equal(pick(items.slice(0, 2)).severity, null);
    assert.deepEqual(result.advisories.map(({ id, severity: level, url }) => [id, level, url]), [
        ["OSV-A", "HIGH", "https://osv.dev/vulnerability/OSV-A"],
        ["OSV-B", "CRITICAL", "https://osv.dev/vulnerability/OSV-B"],
        ["OSV-C", "MODERATE", "https://osv.dev/vulnerability/OSV-C"],
        ["OSV-D", "LOW", "https://osv.dev/vulnerability/OSV-D"],
        ["OSV-E", null, "https://osv.dev/vulnerability/OSV-E"],
        ["OSV-F", null, "https://osv.dev/vulnerability/OSV-F"],
    ]);
    assert.deepEqual(result.advisories[1].aliases, ["CVE-2025-1234"]);
    assert.equal(result.advisories[1].summary, "Example");
    assert.equal(result.advisories[5].summary, null);
});
