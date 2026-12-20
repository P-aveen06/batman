import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { recordCase, sonarFilename } from "../../evals/gatekeeper/record.js";
import { runEval } from "../../evals/gatekeeper/run.js";
import { scoreGatekeeper } from "../../evals/gatekeeper/scoring.js";
import { collectFindings } from "../lib/findings.js";
import { createReplaySonarClient, createSonarClient } from "../lib/sonar-client.js";
import { answer, script, usage } from "./fixtures/report-agent.js";

async function scratch(t) {
    const dir = await mkdtemp(join(tmpdir(), "gatekeeper-eval-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value));

test("recording saves analyzed wrappers and selectively captures details for replay", async (t) => {
    const caseDir = await scratch(t);
    const dest = join(caseDir, "sonar");
    const fileKey = "fixture-project:src/example.js";
    const ruleKey = "javascript:S1234";
    const gate = { status: "ERROR", conditions: [] };
    const issues = { issues: [{ key: "issue-1", rule: ruleKey, component: fileKey, line: 5 }],
        rules: [{ key: ruleKey, name: "Example rule" }], paging: { pageIndex: 1, pageSize: 100, total: 1 } };
    const responses = new Map([
        ["/api/qualitygates/project_status", { projectStatus: gate }], ["/api/issues/search", issues],
        ["/api/hotspots/search", { hotspots: [{ key: "hotspot-1", component: fileKey, line: 3 }] }],
        ["/api/hotspots/show", { rule: { key: ruleKey } }],
        ["/api/measures/component_tree", { components: [{ key: fileKey, path: "src/example.js", measures: [
            { metric: "new_coverage", period: { value: "75" } }, { metric: "new_duplicated_lines", value: "4" },
        ] }] }],
        ["/api/sources/lines", { sources: [{ line: 6, isNew: true, lineHits: 0 }] }],
        ["/api/duplications/show", { duplications: [{ blocks: [{ _ref: "1", from: 8, size: 2 }, { _ref: "1", from: 16, size: 2 }] }],
            files: { "1": { key: fileKey } } }],
        ["/api/rules/show", { rule: { key: ruleKey, name: "Example rule" } }],
    ]);
    const requested = [];
    const client = createSonarClient({ organization: "fixture-org", projectKey: "fixture-project", token: "dummy",
        async fetch(url, options) {
            const { hostname, pathname, searchParams } = new URL(url);
            assert.equal(hostname, "sonarqube.us");
            assert.equal(options.method, "GET");
            assert.equal(options.headers.Authorization, "Bearer dummy");
            if (!["/api/rules/show", "/api/hotspots/show"].includes(pathname)) {
                assert.equal(searchParams.get("pullRequest"), "7");
            }
            requested.push(pathname);
            return Response.json(responses.get(pathname));
        },
    });
    assert.equal(await recordCase({ caseDir, pr: 7, client }), 8);
    assert.deepEqual(requested.toSorted(), [...responses.keys()].sort());
    assert.deepEqual(await readdir(caseDir), ["sonar"]);
    assert.deepEqual(await readJson(join(dest, "gate.json")), gate);
    assert.deepEqual(await readJson(join(dest, "issues.json")), issues);
    assert.ok((await readdir(dest)).includes(sonarFilename("lines", fileKey)));
    const replay = createReplaySonarClient(dest);
    const { findings } = await collectFindings({ sonar: replay });
    assert.deepEqual(findings.map(({ source }) => source), ["hotspot", "issue", "coverage", "duplication"]);
    assert.equal((await replay.rule(ruleKey)).rule.name, "Example rule");
    await writeFile(join(dest, "stale.json"), "{}\n");
    await assert.rejects(recordCase({ caseDir, pr: 7, client: { ...client, gate: () => ({ status: "NONE" }) } }), /has not reported/u);
    assert.ok((await readdir(dest)).includes("stale.json"));
    assert.equal(await recordCase({ caseDir, pr: 7, client }), 8);
    assert.ok(!(await readdir(dest)).includes("stale.json"));
    assert.deepEqual(await readdir(caseDir), ["sonar"]);
});

const samplePatch = `diff --git a/example.js b/example.js
--- a/example.js
+++ b/example.js
@@ -1 +1 @@
-export const title = "Old";
+export const title = "New";
`;

async function scriptedCases(dir) {
    const ruleKey = "javascript:S1234";
    const fix = join(dir, "fixtures", "G1");
    const judge = join(dir, "fixtures", "J1");
    const sonar = join(fix, "sonar");
    await Promise.all([mkdir(sonar, { recursive: true }), mkdir(judge, { recursive: true })]);
    const target = { file: "example.js", kind: "fix_code", lines: [1, 1] };
    await Promise.all([
        writeJson(join(dir, "cases.json"), [{ id: "G1" }, { id: "G2" }, { id: "J1", mode: "judge" }]),
        writeFile(join(judge, "patch.diff"), samplePatch), writeFile(join(fix, "patch.diff"), samplePatch),
        writeJson(join(judge, "checks.json"), [{ type: "review", checkId: "AC1", title: "Update title", text: "Exports the new title." }]),
        writeJson(join(judge, "expected.json"), { result: "pass" }),
        writeJson(join(fix, "expected.json"), { items: [{ ...target, actionIncludes: ["title"] }], verdict: "red" }),
        writeJson(join(sonar, "gate.json"), { status: "ERROR", conditions: [] }),
        writeJson(join(sonar, "issues.json"), { issues: [{ rule: ruleKey, line: 1, component: "fixture:example.js" }] }),
        writeJson(join(sonar, "hotspots.json"), { hotspots: [] }), writeJson(join(sonar, "measures.json"), { components: [] }),
        writeJson(join(sonar, sonarFilename("rule", ruleKey)), { rule: { name: "Example rule", descriptionSections: [
            { key: "root_cause", content: "Sample issue." },
        ] } }),
    ]);
    const brief = { summary: "Revise the title", confidence: "high", hotspotProposals: [], needsHuman: [],
        items: [{ ...target, findingIds: ["F1"], action: "Revise the exported title.", why: "Match the house style." }] };
    return { brief, ruleKey };
}

test("scripted evaluation extracts, patches, scores and logs repeats and skips without real credentials", async (t) => {
    const dir = await scratch(t);
    const { brief, ruleKey } = await scriptedCases(dir);
    const skipped = [];
    const repos = [];
    const report = await runEval({ dir, args: ["--cases", "J1,G2,G1", "--repeats", "2"], now: new Date("2027-01-15T12:34:56Z"),
        onSkip: (id) => skipped.push(id),
        async unpack(repoDir) {
            repos.push(repoDir);
            await writeFile(join(repoDir, "example.js"), 'export const title = "Old";\n');
        },
        createProvider() {
            let turn = 0;
            return script(async ({ messages }) => {
                const prompt = messages[1].content;
                if (prompt.includes("<untrusted_review_check_data>")) {
                    assert.match(prompt, /Exports the new title/u);
                    return { content: "VERDICT: CORRECT", usage };
                }
                assert.match(prompt, /findings_data[\s\S]*export const title =/u);
                assert.equal(await readFile(join(repos.at(-1), "example.js"), "utf8"), 'export const title = "New";\n');
                if (++turn === 1) {
                    return { content: "", usage, toolCalls: [{ id: "sample-rule", name: "get_rule", arguments: { ruleKey } }] };
                }
                return answer(brief);
            });
        },
    });
    assert.equal(report.resultsPath, join(dir, "results", "2027-01-15-1234-gatekeeper-v1.json"));
    assert.equal(report.eventsPath, join(dir, "results", "2027-01-15-1234-gatekeeper-v1.events.jsonl"));
    assert.deepEqual(skipped, ["G2"]);
    assert.deepEqual(report.cases.map(({ id, passed, status }) => [id, passed ?? status]), [["J1", true], ["G2", "not recorded"], ["G1", true]]);
    assert.deepEqual(report.cases[2].runs.map(({ result }) => result.verdict), ["red", "red"]);
    assert.deepEqual((await readJson(report.resultsPath)).cases, JSON.parse(JSON.stringify(report.cases)));
    const events = (await readFile(report.eventsPath, "utf8")).trim().split("\n").map((event) => JSON.parse(event));
    assert.deepEqual(events.filter(({ tool }) => tool === "get_rule").map(({ case: id, repeat, cached }) => [id, repeat, cached]),
        [["G1", 1, false], ["G1", 2, true]]);
    assert.deepEqual(events.filter(({ mode, type }) => mode === "judge" && type === "gatekeeper_done").map(({ repeat }) => repeat), [1, 2]);
    assert.equal(repos.length, 2);
    for (const repo of repos) {
        await assert.rejects(stat(repo), { code: "ENOENT" });
    }
    const missing = await runEval({ dir, args: ["--cases", "G2"], now: new Date("2027-01-15T12:35:00Z"),
        createProvider: () => assert.fail("no provider needed"), unpack: () => assert.fail("no checkout needed") });
    assert.deepEqual(missing.cases, [{ id: "G2", status: "not recorded", runs: [] }]);
    assert.equal(await readFile(missing.eventsPath, "utf8"), "");
});

function evidence(turns, tools = []) {
    return { traceEvents: Array.from({ length: turns }, () => ({ kind: "model.requested" })),
        output: { content: "", toolResults: tools.map((name, index) => ({ name, id: `C${index + 1}`, ok: true, content: {} })) } };
}

test("brief scoring separates exact IDs and routing, answer evidence, and Omega trace efficiency", async (t) => {
    const repoDir = await scratch(t);
    const file = "example.js";
    await writeFile(join(repoDir, file), "export const title = 'example';\n");
    const findings = [{ id: "F1", source: "issue" }, { id: "F2", source: "hotspot" }];
    const action = "Remove the unused title binding.";
    const brief = { summary: "Revise the patch.", confidence: "high", needsHuman: [],
        items: [{ findingIds: ["F1"], kind: "fix_code", file, lines: [9, 9], action, why: "It is unused." }],
        hotspotProposals: [{ findingId: "F2", proposal: "safe", reason: "The input is constant." }] };
    const result = { status: "ok", brief, verdict: "needs_you", usage: { inputTokens: 20, cacheReadInputTokens: 5, totalTokens: 25 } };
    const expected = { items: [{ file, kind: "fix_code", lines: [12, 12], actionIncludes: ["TITLE"] }],
        maxItems: 1, verdict: "needs_you", differentActionFrom: "Rename the binding." };
    const score = (actual, criteria = expected, trace = evidence(4, ["read_file"])) =>
        scoreGatekeeper(actual, criteria, trace, { findings, repoDir });

    const baseline = await score(result);
    assert.equal(baseline.passed, true);
    assert.equal(baseline.efficiency.cacheHitRatio, 0.25);
    const routed = structuredClone(result);
    routed.brief.items[0].findingIds = ["F2", "F2"];
    const wrong = await score(routed);
    assert.equal(wrong.shape.passed, false);
    assert.match(wrong.shape.issues.map(({ message }) => message).join("\n"), /belongs only in hotspotProposals/u);
    assert.match(wrong.shape.issues.map(({ message }) => message).join("\n"), /appears more than once/u);
    assert.equal((await score(result, { ...expected, verdict: "red" })).shape.passed, false);
    assert.equal((await score(result, { ...expected, differentActionFrom: action })).answer.passed, false);
    assert.equal((await score(result, { ...expected, maxItems: 0 })).answer.passed, false);
    for (const change of [{ lines: [13, 13] }, { kind: "add_test" }, { actionIncludes: ["replace"] }]) {
        assert.equal((await score(result, { ...expected, items: [{ ...expected.items[0], ...change }] })).answer.passed, false);
    }
    const inefficient = await score(result, expected, evidence(5, ["git_diff"]));
    assert.equal(inefficient.shape.passed, true);
    assert.equal(inefficient.answer.passed, true);
    assert.equal(inefficient.efficiency.passed, false);
    for (const { score } of Object.values(inefficient.efficiency.judges)) {
        assert.ok(score < 1);
    }
});

test("judge scoring requires the exact result and trace evidence", async () => {
    const expected = { result: "fail" };
    assert.equal((await scoreGatekeeper({ result: "fail" }, expected, evidence(1))).passed, true);
    assert.equal((await scoreGatekeeper({ result: "uncertain" }, expected, evidence(1))).answer.passed, false);
    assert.equal((await scoreGatekeeper({ result: "fail" }, expected)).efficiency.passed, false);
});
