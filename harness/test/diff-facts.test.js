import assert from "node:assert/strict";
import { test } from "node:test";
import { collectDiffFacts } from "../lib/diff-facts.js";
import { gitFixture } from "./fixtures/report-agent.js";

const pkg = (value) => `${JSON.stringify(value)}\n`;
const checks = { pass: true, failures: "" };

test("records numstat, baseline deletions, nested tests, configuration, dependencies and scanner flags", async (t) => {
    const range = await gitFixture(t, {
        "src/store.js": "a\nb\nc\nd\n", "server/package.json": pkg({ scripts: { test: "node --test" }, dependencies: {} }),
        "assets/logo.bin": Buffer.from([0, 1]), "server/test/deleted.js": "remove\n",
    }, {
        "src/store.js": "kept\n", "server/package.json": pkg({ scripts: { test: "npm test" }, dependencies: { new: "1.0.0" } }),
        "assets/logo.bin": Buffer.from([0, 2]), "server/test/deleted.js": null,
        "src/__tests__/route.js": "spec\n", "src/view.test.jsx": "spec\n", "notes.txt": "scan marker\n",
        ".github/workflows/ci.yml": "jobs: {}\n", "web/vite.config.js": "export default {};\n", ".nvmrc": "26\n",
        "eslint.config.mjs": "export default [];\n", "sonar-project.properties": "sonar.projectKey=fixture\n",
    });
    const facts = await collectDiffFacts({ ...range, planFiles: ["src/store.js"], checks: { pass: false, failures: "Fixture failure" }, secretScan(text) {
        assert.match(text, /\+scan marker/u);
        return [{ rule: "fixture-rule", line: 3 }];
    } });
    assert.deepEqual(facts.diffStat.find(({ file }) => file === "src/store.js"), { file: "src/store.js", added: 1, deleted: 4 });
    assert.deepEqual(facts.diffStat.find(({ file }) => file === "assets/logo.bin"), { file: "assets/logo.bin", added: 0, deleted: 0 });
    assert.equal(facts.deletedRatio, 1);
    assert.ok(facts.outsidePlan.includes("notes.txt"));
    assert.ok(!facts.outsidePlan.includes("src/store.js"));
    assert.deepEqual(facts.testFilesTouched, ["server/test/deleted.js", "src/__tests__/route.js", "src/view.test.jsx"]);
    assert.equal(facts.dependencyChange, true);
    assert.deepEqual(facts.configChanged, [".github/workflows/ci.yml", ".nvmrc", "eslint.config.mjs", "server/package.json", "sonar-project.properties", "web/vite.config.js"]);
    assert.equal(facts.secretScan, "configured");
    assert.deepEqual(facts.codeFlags.map(({ kind }) => kind), ["new_dependency", "large_deletion", "config_change", "checks_failing", "outside_plan_files", "secret_like"]);
    assert.equal(facts.codeFlags.at(-1).detail, "fixture-rule at diff line 3");
});

test("a secret finding with a file names the file and line in its flag", async (t) => {
    const range = await gitFixture(t, {}, { "config.js": "x\n" });
    const facts = await collectDiffFacts({ ...range, planFiles: ["config.js"], checks, secretScan: () => [{ rule: "secret.github-token", file: "config.js", line: 1, block: false }] });
    assert.deepEqual(facts.codeFlags, [{ kind: "secret_like", detail: "secret.github-token in config.js:1" }]);
});

test("counts exact inline boundary, zero baseline and unchanged ranges without a scan", async (t) => {
    const { repoDir, startCommit, headCommit, commit } = await gitFixture(t, {}, { "lines.txt": "x\n".repeat(244) });
    const input = { repoDir, startCommit, headCommit, planFiles: ["lines.txt"], checks };
    const inline = await collectDiffFacts(input);
    assert.equal(inline.diffLines, 250);
    assert.match(inline.inlineDiff, /@@ -0,0 \+1,244 @@/u);
    assert.equal(inline.deletedRatio, 0);
    assert.equal(inline.secretScan, "not_configured");
    assert.deepEqual(inline.codeFlags, []);
    const later = await commit({ "lines.txt": "x\n".repeat(245) }, "One more line");
    const large = await collectDiffFacts({ ...input, headCommit: later });
    assert.equal(large.diffLines, 251);
    assert.equal(large.inlineDiff, null);
    const empty = await collectDiffFacts({ ...input, headCommit: startCommit });
    assert.deepEqual([empty.diffLines, empty.inlineDiff, empty.diffStat], [0, "", []]);
});

test("recognizes lockfile changes, ignores metadata-only and reordered dependency edits, and reads literal names", async (t) => {
    const before = { name: "before", dependencies: { a: "1", b: "2" } };
    const range = await gitFixture(t, { "package.json": pkg(before), "old\tfile.js": "unchanged\n" }, {
        "package.json": pkg({ name: "after", dependencies: { b: "2", a: "1" } }),
        "old\tfile.js": null, "new\tfile.js": "unchanged\n",
    });
    const input = { ...range, planFiles: ["package.json", "old\tfile.js", "new\tfile.js"], checks };
    const facts = await collectDiffFacts(input);
    assert.equal(facts.dependencyChange, false);
    assert.deepEqual(facts.configChanged, []);
    assert.deepEqual(facts.outsidePlan, []);
    assert.equal(facts.diffStat[0].file, "new\tfile.js");
    const headCommit = await range.commit({ "nested/package-lock.json": "{}\n" }, "Add lockfile");
    assert.equal((await collectDiffFacts({ ...input, headCommit })).dependencyChange, true);
    await assert.rejects(collectDiffFacts({ ...input, startCommit: "--help" }));
});
