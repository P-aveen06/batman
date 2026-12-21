import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectFindings } from "../lib/findings.js";

const pr = 137;
const component = "project:src/app.js";
const issue = (key, type, severity, extra = {}) => ({ key, type, severity, component, rule: "js:rule", line: 12, message: key, ...extra });
const metric = (name, value) => ({ metric: name, period: { value } });
const stub = (overrides) => ({
    gate: async () => ({ status: "OK", conditions: [] }),
    issues: async () => ({ issues: [], rules: [] }),
    hotspots: async () => ({ hotspots: [] }),
    measures: async () => ({ components: [] }),
    ...overrides,
});

async function repository(t) {
    const root = await mkdtemp(join(tmpdir(), "sonar-findings-"));
    t.after(() => rm(root, { force: true, recursive: true }));
    const repoDir = join(root, "repo");
    await mkdir(join(repoDir, "src"), { recursive: true });
    await writeFile(join(repoDir, "src/app.js"), Array.from({ length: 30 }, (_, index) => `row ${index + 1}`).join("\n"));
    await writeFile(join(root, "private.js"), "out-of-repository data");
    await symlink(join(root, "private.js"), join(repoDir, "src/link.js"));
    return repoDir;
}

test("prioritizes failed checks, tests, severe issues, hotspots, and smells; enriches and matches previous findings", async (t) => {
    const repoDir = await repository(t);
    const hotRequests = [];
    const sonar = stub({
        gate: async () => ({ status: "ERROR", conditions: [
            { status: "ERROR", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80.0", actualValue: "42.1" },
            { status: "OK", metricKey: "new_reliability_rating" },
            { status: "ERROR", metricKey: "new_security_rating", comparator: "GT", errorThreshold: "1", actualValue: "3" },
        ] }),
        issues: async () => ({
            rules: [{ key: "js:rule", name: "Sonar rule name" }, { key: "js:hot-rule", type: "SECURITY_HOTSPOT" }],
            issues: [
                issue("smell-minor", "CODE_SMELL", "MINOR"), issue("bug", "BUG", "MAJOR", { textRange: { startLine: 11, endLine: 13 } }),
                issue("vulnerability", "VULNERABILITY", undefined, {
                    message: "x".repeat(400), impacts: [{ severity: "LOW" }, { severity: "HIGH" }],
                }), issue("smell-critical", "CODE_SMELL", "CRITICAL"),
                issue("bug", "BUG", "MAJOR"), issue("ignore-me", "SECURITY_HOTSPOT", "BLOCKER"),
                issue("hot-id", undefined, "BLOCKER", { rule: "js:hot-rule" }),
            ],
        }),
        hotspots: async () => ({ hotspots: [{ key: "hot-id", component, line: 9 }, { key: "hot-id", component, line: 9 }] }),
        hotspot: async (key) => {
            hotRequests.push(key);
            return {
                component: { key: component, path: "src/app.js" }, textRange: { startLine: 9, endLine: 10 },
                rule: { key: "js:hot-rule", name: "Review this", securityCategory: "authentication", vulnerabilityProbability: "HIGH",
                    riskDescription: `<p>Review &amp; verify.</p><p>${"x".repeat(900)}</p>` },
            };
        },
    });
    const result = await collectFindings({ sonar, pr, repoDir,
        checks: [
            { checkId: "smoke", title: "Smoke check", expected: "ok", actual: "é".repeat(700), result: "fail", file: "src/app.js", lines: [12, 14] },
            { checkId: "passed", result: "pass" }, { id: "bool", passed: false, steps: [{ passed: false, detail: "Wrong status" }] },
            { checkId: "no-status" },
        ],
        tests: [{ name: "does the thing", file: "src/app.js", message: "🚦".repeat(400) }],
        previousFindings: [{ fingerprint: "issue|js:rule|src/app.js|2" }, { source: "check", ruleKey: "smoke", file: "src/app.js", lines: [10, 10] }],
    });
    assert.deepEqual(result.findings.map(({ source, issueKey }) => issueKey ?? source), [
        "check", "check", "check", "test", "vulnerability", "bug", "hotspot", "smell-critical", "smell-minor",
    ]);
    assert.deepEqual(hotRequests, ["hot-id"]);
    assert.equal(result.total, 9);
    assert.equal(result.overflow, false);
    assert.deepEqual(result.failedConditions, [
        { metric: "new_coverage", comparator: "LT", threshold: 80, actual: 42.1 },
        { metric: "new_security_rating", comparator: "GT", threshold: 1, actual: 3 },
    ]);
    const [check, booleanCheck, noStatusCheck, failure, vulnerability, bug, hot] = result.findings;
    assert.equal(check.id, "F1");
    assert.equal(check.expected, "ok");
    assert.equal(Buffer.byteLength(check.actual), 1024);
    assert.equal(check.repeat, true);
    assert.equal(check.fingerprint, "check|smoke|src/app.js|2");
    assert.equal(booleanCheck.actual, "Wrong status");
    assert.equal(noStatusCheck.checkId, "no-status");
    assert.equal(failure.testName, "does the thing");
    assert.equal(Buffer.byteLength(failure.testMessage), 1024);
    assert.equal(vulnerability.message.length, 300);
    assert.equal(vulnerability.severity, "HIGH");
    assert.equal(bug.ruleName, "Sonar rule name");
    assert.deepEqual(bug.lines, [11, 13]);
    assert.equal(bug.repeat, true);
    assert.equal(bug.snippet, Array.from({ length: 13 }, (_, offset) => `${offset + 6}: row ${offset + 6}`).join("\n"));
    assert.equal(hot.hotspotKey, "hot-id");
    assert.equal(hot.category, "authentication");
    assert.equal(hot.vulnerabilityProbability, "HIGH");
    assert.equal(hot.ruleKey, "js:hot-rule");
    assert.equal(hot.risk.length, 800);
    assert.match(hot.risk, /^Review & verify\./u);
    assert.equal(hot.repeat, false);
});

test("keeps distinct findings sharing a fingerprint, counts beyond the cap, and never snippets blocked or missing paths", async (t) => {
    const repoDir = await repository(t);
    const issues = [
        issue("blocked", "BUG", "MAJOR", { component: "project:.env.local", line: 1 }),
        issue("link", "BUG", "MAJOR", { component: "project:src/link.js", line: 1 }),
        issue("missing", "BUG", "MAJOR", { component: "project:src/absent.js", line: 1 }),
        {},
        ...Array.from({ length: 54 }, (_, index) => issue(`finding-${index}`, "CODE_SMELL", "MINOR")),
    ];
    const sonar = stub({ issues: async () => ({ issues }) });
    const result = await collectFindings({ sonar, pr, repoDir });
    const { findings } = result;
    assert.equal(result.total, 58);
    assert.equal(result.overflow, true);
    assert.equal(findings.length, 50);
    assert.equal(findings.at(-1).id, "F50");
    assert.deepEqual(findings.slice(0, 3).map(({ snippet }) => snippet), [null, null, null]);
    assert.equal(findings[0].file, null);
    assert.notEqual(findings[3].id, findings[4].id);
    assert.equal(findings[3].fingerprint, findings[4].fingerprint);
    const incomplete = await collectFindings({ sonar: stub({ issues: async () => ({ issues: [{}] }) }), pr, repoDir });
    assert.equal(incomplete.findings[0].message, "Sonar issue");
    assert.equal(incomplete.findings[0].snippet, null);
});

test("reports overflow when higher-priority findings hide an otherwise pending hotspot", async () => {
    const checks = Array.from({ length: 50 }, (_, index) => ({ checkId: `check-${index}`, result: "fail" }));
    const exactlyFull = await collectFindings({ sonar: stub(), checks, pr });
    assert.equal(exactlyFull.total, 50);
    assert.equal(exactlyFull.overflow, false);
    const sonar = stub({ hotspots: async () => ({ hotspots: [{ key: "hidden" }], paging: { total: 1 } }) });
    const truncated = await collectFindings({ sonar, checks, pr });
    assert.equal(truncated.total, 51);
    assert.equal(truncated.overflow, true);
    assert.equal(JSON.parse(JSON.stringify(truncated)).hasHiddenHotspots, true);
    assert.ok(truncated.findings.every(({ source }) => source === "check"));
    const visible = await collectFindings({ sonar, checks: checks.slice(1), pr });
    assert.equal(visible.findings.at(-1).source, "hotspot");
    assert.equal(visible.findings.at(-1).risk, "Sonar did not provide a risk description.");
    assert.equal(Object.hasOwn(visible, "hasHiddenHotspots"), false);
});

test("uses new coverage periods and strict new uncovered lines, merging only contiguous ranges", async () => {
    const queried = [];
    const sonar = stub({
        measures: async () => ({ components: [
            { key: component, path: "src/app.js", measures: [metric("new_coverage", "75.0")] },
            { key: "project:branches.js", measures: [metric("new_coverage", "71")] },
            { key: "project:threshold.js", measures: [{ metric: "new_coverage", value: "80" }] },
            { key: "project:old.js", measures: [{ metric: "coverage", value: "50" }] },
            { key: "project:unknown.js", measures: [metric("new_coverage", "")] },
        ] }),
        sourceLines: async (key, pullRequest) => {
            queried.push([key, pullRequest]);
            if (key !== component) {
                return { sources: [{ line: 6, isNew: true, lineHits: 2 }] };
            }
            return { sources: [
                { line: 18, isNew: true, lineHits: 0 }, { line: 8, isNew: true, lineHits: 0 },
                { line: 10, isNew: true, lineHits: 0 }, { line: 9, isNew: true, lineHits: 0 },
                { line: 9, isNew: true, lineHits: 0 }, { line: 11, isNew: true, lineHits: 1 },
                { line: 12, isNew: true }, { line: 13, isNew: false, lineHits: 0 }, { line: 17, isNew: true, lineHits: "0" },
            ] };
        },
    });
    const { findings } = await collectFindings({ sonar, pr });
    assert.deepEqual(queried, [[component, pr], ["project:branches.js", pr]]);
    assert.deepEqual(findings.map(({ source, file, lines, newCoverage, uncovered }) => ({ source, file, lines, newCoverage, uncovered })), [
        { source: "coverage", file: "src/app.js", lines: [8, 10], newCoverage: 75, uncovered: [[8, 10], [18, 18]] },
        { source: "coverage", file: "branches.js", lines: null, newCoverage: 71, uncovered: [] },
    ]);
});

test("maps duplication references to file spans and counts each multi-file group once", async () => {
    const other = "project:src/other.js";
    const queried = [];
    const sonar = stub({
        measures: async () => ({ components: [
            { key: component, measures: [metric("new_duplicated_lines", "6")] },
            { key: other, measures: [metric("new_duplicated_lines", "6")] },
        ] }),
        duplications: async (key, pullRequest) => {
            queried.push([key, pullRequest]);
            if (key === component) {
                return {
                    duplications: [
                        { blocks: [{ _ref: "b", from: 20, size: 6 }, { _ref: "a", from: 1, size: 6 }, { _ref: "a", from: 1, size: 6 }] },
                        { blocks: [{ _ref: "unknown", from: 1, size: 3 }, { _ref: "a", from: 1, size: 0 }] },
                    ],
                    files: { a: { key: component }, b: { path: "src/other.js" } },
                };
            }
            return {
                duplications: [{ blocks: [{ _ref: "1", from: 1, size: 6 }, { _ref: "2", from: 20, size: 6 }] }],
                files: { 1: { key: component }, 2: { key: other } },
            };
        },
    });
    const { findings, total } = await collectFindings({ sonar, pr });
    assert.deepEqual(queried, [[component, pr], [other, pr]]);
    assert.equal(total, 1);
    const [duplicate] = findings;
    assert.equal(duplicate.source, "duplication");
    assert.equal(duplicate.file, "src/app.js");
    assert.deepEqual(duplicate.lines, [1, 6]);
    assert.deepEqual(duplicate.blocks, [{ file: "src/other.js", lines: [20, 25] }, { file: "src/app.js", lines: [1, 6] }]);
});

test("a sources or duplications lookup that still fails after retries keeps the coverage finding with empty uncovered", async () => {
    const lookups = [];
    const sonar = stub({
        measures: async () => ({ components: [
            { key: component, path: "src/app.js", measures: [metric("new_coverage", "42"), metric("new_duplicated_lines", "4")] },
        ] }),
        sourceLines: async (key, pullRequest) => {
            lookups.push(["sourceLines", key, pullRequest]);
            throw new Error("Sonar api/sources/lines: HTTP 404");
        },
        duplications: async (key, pullRequest) => {
            lookups.push(["duplications", key, pullRequest]);
            throw new Error("Sonar api/duplications/show: HTTP 404");
        },
    });
    const result = await collectFindings({ sonar, pr });
    assert.deepEqual(lookups, [["sourceLines", component, pr], ["duplications", component, pr]]);
    assert.equal(result.total, 1);
    const [coverage] = result.findings;
    assert.equal(coverage.source, "coverage");
    assert.equal(coverage.file, "src/app.js");
    assert.equal(coverage.newCoverage, 42);
    assert.deepEqual(coverage.uncovered, []);
    assert.equal(coverage.lines, null);
});
