import assert from "node:assert/strict";
import { test } from "node:test";
import { createToolBudget, jsonBytes, TOOL_BUDGET_ERROR } from "../tools/budget.js";
import { createGitDiff } from "../tools/git-diff.js";
import { gitFixture } from "./fixtures/report-agent.js";

test("git_diff paginates literal paths with a 300-line cap and validates inputs", async (t) => {
    const range = await gitFixture(t, {}, { "src/many.js": "x\n".repeat(340), "src/a.js": "match\n" });
    const diff = createGitDiff(range);
    assert.equal(diff.mutating, false);
    const path = "src/many.js";
    const first = await diff.execute({ path });
    assert.deepEqual([first.path, first.fromLine, first.toLine, first.totalLines, first.truncated], [path, 1, 300, 346, true]);
    assert.equal(first.note, "call again with fromLine 301");
    const second = await diff.execute({ path, fromLine: 301 });
    assert.equal(second.text, Array(46).fill("+x").join("\n"));
    assert.deepEqual([second.fromLine, second.toLine, second.truncated], [301, 346, false]);
    assert.equal((await diff.execute({ path: "src/*.js" })).totalLines, 0);
    assert.equal((await diff.execute({ path, fromLine: 500 })).truncated, false);
    for (const blocked of ["../src/a.js", "/etc/hosts", ".git/config", ".env.test", "C:\\file.js", "node_modules/a.js"]) {
        assert.match((await diff.execute({ path: blocked })).error, /excluded/u);
    }
    assert.match((await diff.execute({ fromLine: 0 })).error, /positive integer/u);
    assert.match((await createGitDiff({ ...range, headCommit: "--help" }).execute({})).error, /Unable/u);
});

test("git_diff bounds UTF-8 JSON bytes, advances oversized rows and shares its run budget", async (t) => {
    const range = await gitFixture(t, {}, { "a.js": `${"é\"".repeat(6500)}\nlast\n`, "b.js": "wide content\n" });
    const { execute } = createGitDiff(range);
    const header = await execute({ path: "a.js" });
    assert.equal(header.toLine, 6);
    assert.equal(header.truncated, true);
    const clipped = await execute({ path: "a.js", fromLine: 7 });
    assert.equal(clipped.toLine, 7);
    assert.ok(jsonBytes(clipped) <= 12 * 1024);
    assert.match(clipped.text, /^\+é/u);
    assert.equal(clipped.note, "call again with fromLine 8");
    assert.equal((await execute({ path: "a.js", fromLine: 8 })).text, "+last");
    const observed = [];
    const limited = createGitDiff({ ...range, budget: createToolBudget(20, (event) => observed.push(event)) });
    for (let call = 0; call < 2; call++) {
        assert.deepEqual(await limited.execute({ path: "b.js" }), { error: TOOL_BUDGET_ERROR });
    }
    assert.deepEqual(observed.map(({ limit, max }) => [limit, max]), [["bytes", 20]]);
});
