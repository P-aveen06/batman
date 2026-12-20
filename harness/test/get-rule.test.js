import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createToolBudget, jsonBytes, TOOL_BUDGET_ERROR } from "../tools/budget.js";
import { createGetRule } from "../tools/get-rule.js";

const ruleKey = "javascript:S1481";
const authRule = { rule: { name: "Unused variables", type: "CODE_SMELL", descriptionSections: [
    { key: "introduction", content: "Do not include" },
    { key: "root_cause", content: "<p>Unused &amp; misleading</p>" },
    { key: "how_to_fix", content: "<p>Remove <code>unused</code> declarations.</p>" },
] } };

async function fixture(t, response, maxBytes = 40 * 1024) {
    const cacheDir = await mkdtemp(join(tmpdir(), "gatekeeper-rule-"));
    t.after(() => rm(cacheDir, { recursive: true, force: true }));
    const calls = [];
    const accesses = [];
    const { execute } = createGetRule({
        sonar: { async rule(key) { calls.push(key); return response(); } }, cacheDir,
        findings: [{ ruleKey }, { ruleKey: "../../not:allowed" }], budget: createToolBudget(maxBytes),
        onAccess: (event) => accesses.push(event),
    });
    return { execute, cacheDir, calls, accesses };
}

test("get_rule allows only finding keys and caches cleaned rule text on disk", async (t) => {
    const { execute, cacheDir, calls, accesses } = await fixture(t, () => authRule);
    for (const key of ["javascript:S0", "../../not:allowed"]) {
        assert.match((await execute({ ruleKey: key })).error, /only rule keys/iu);
    }
    const expected = { key: ruleKey, name: "Unused variables", type: "CODE_SMELL", why: "Unused & misleading", howToFix: "Remove unused declarations." };
    assert.deepEqual(await execute({ ruleKey }), expected);
    assert.deepEqual(JSON.parse(await readFile(join(cacheDir, "javascript_S1481.json"), "utf8")), expected);
    assert.deepEqual(await execute({ ruleKey }), expected);
    assert.deepEqual(calls, [ruleKey]);
    assert.deepEqual(accesses.map(({ cached }) => cached), [false, true]);
});

test("anonymous rules bypass cache; arbitrary Sonar errors are not returned", async (t) => {
    const { execute, cacheDir, calls } = await fixture(t, () => ({ rule: { name: "Unused variables" } }));
    const result = await execute({ ruleKey });
    assert.deepEqual([result.why, result.howToFix, result.note], [null, null, "rule text needs a Sonar token"]);
    assert.deepEqual(await execute({ ruleKey }), result);
    assert.equal(calls.length, 2);
    assert.deepEqual(await readdir(cacheDir), []);
    const unavailable = await fixture(t, () => { throw new Error("private upstream response"); });
    assert.deepEqual(await unavailable.execute({ ruleKey }), { error: "Unable to read the Sonar rule." });
});

test("rule output fits the UTF-8 JSON cap, even with escaping and a broken cache", async (t) => {
    const { execute, cacheDir, calls } = await fixture(t, () => ({ rule: { descriptionSections: [
        { key: "root_cause", content: "é\\\"".repeat(2000) }, { key: "how_to_fix", content: "🙂".repeat(4000) },
    ] } }));
    await writeFile(join(cacheDir, "javascript_S1481.json"), "invalid JSON");
    const result = await execute({ ruleKey });
    assert.ok(jsonBytes(result) <= 3072);
    assert.match(result.why, /^é/u);
    assert.match(result.howToFix, /^🙂/u);
    assert.deepEqual(await execute({ ruleKey }), result);
    assert.deepEqual(calls, [ruleKey]);
    const limited = await fixture(t, () => authRule, 1);
    assert.deepEqual(await limited.execute({ ruleKey }), { error: TOOL_BUDGET_ERROR });
    assert.deepEqual(await limited.execute({ ruleKey }), { error: TOOL_BUDGET_ERROR });
    assert.equal(limited.calls.length, 1);
});
