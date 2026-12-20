import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildRepoMap } from "../lib/repo-map.js";
import { createToolBudget, jsonBytes, TOOL_BUDGET_ERROR } from "../tools/budget.js";
import { createReadFile } from "../tools/read-file.js";
import { createSearchCode } from "../tools/search-code.js";

const SHORT = "const needle = 1;\nconst other = 2;\n";

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), "planner-tools-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repoDir = join(root, "repo");
    await mkdir(repoDir);
    const entries = {
        "src/short.js": SHORT, "src/many.js": (`needle ${"x".repeat(180)}\n`).repeat(220),
        "src/wide.txt": `${"é".repeat(9000)}\nend\n`, "src/empty.js": "", "src/short-lines.txt": "short\n".repeat(230),
        "package.json": '{"scripts":{"build":"node build.js","test":"node --test"}}',
        "yarn.lock": "needle", "package-lock.json": "needle", ".env.local": "needle secret",
        "dist/out.js": "needle", "coverage/out.js": "needle", "node_modules/out.js": "needle",
    };
    for (const [path, content] of Object.entries(entries)) {
        await mkdir(join(repoDir, path, ".."), { recursive: true });
        await writeFile(join(repoDir, path), content);
    }
    await writeFile(join(root, "outside.txt"), "needle outside");
    await symlink("../outside.txt", join(repoDir, "escape.txt"));
    await symlink(".env.local", join(repoDir, "alias.txt"));
    const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: repoDir, stdio: "ignore" });
    git("init", "-q");
    git("add", ".");
    return repoDir;
}

function makeTools(repoDir, budget = createToolBudget(100_000)) {
    const read = createReadFile({ repoDir, budget });
    const search = createSearchCode({ repoDir, budget });
    return { read: read.execute, search: search.execute };
}

test("read_file numbers the selected lines and caps lines and UTF-8 JSON bytes", async (t) => {
    const { read } = makeTools(await fixture(t));
    assert.deepEqual(await read({ path: "src/short.js", startLine: 2, endLine: 3 }), {
        path: "src/short.js", startLine: 2, endLine: 2, totalLines: 2, text: "2: const other = 2;",
    });
    const many = await read({ path: "src/many.js", startLine: 215 });
    assert.equal(many.totalLines, 220);
    assert.match(many.text, /^215: needle/u);
    assert.equal(many.endLine, 220);
    const lineCap = await read({ path: "src/short-lines.txt", startLine: 3 });
    assert.equal(lineCap.endLine, 202);
    assert.equal(lineCap.totalLines, 230);
    assert.equal(lineCap.truncated, true);
    const capped = await read({ path: "src/many.js" });
    assert.equal(capped.truncated, true);
    assert.ok(jsonBytes(capped) <= 8192);
    const utf8 = await read({ path: "src/wide.txt" });
    assert.equal(utf8.truncated, true);
    assert.equal(utf8.endLine, 1);
    assert.ok(jsonBytes(utf8) <= 8192);
    assert.match((await read({ path: "src/short.js", startLine: 2, endLine: 1 })).error, /endLine/u);
});

test("paths reject absolute paths, escapes, symlinks to secrets, excluded paths and directories", async (t) => {
    const repoDir = await fixture(t);
    const { read, search } = makeTools(repoDir);
    for (const path of [join(repoDir, "src/short.js"), "../outside.txt", "escape.txt", "alias.txt", ".env.local", ".git/config", "node_modules/out.js", "dist/out.js", "coverage/out.js", "package-lock.json", "src", "missing.js", "C:\\test.js"]) {
        assert.ok((await read({ path })).error, path);
    }
    assert.match((await search({ pattern: "needle", glob: "../*" })).error, /outside/u);
    const { hits } = await search({ pattern: "needle", glob: "**/out.js" });
    assert.deepEqual(hits, []);
    assert.deepEqual((await search({ pattern: "needle secret" })).hits, []);
});

test("git grep supports regex/glob and cuts hits and lines without opening excluded files", async (t) => {
    const { search } = makeTools(await fixture(t));
    const result = await search({ pattern: "needl[e]", glob: "src/*.js" });
    assert.equal(result.hits.length, 20);
    assert.equal(result.hits[0].length, 160);
    assert.match(result.hits[0], /^src\/many\.js:1: needle/u);
    assert.equal(result.truncated, true);
    assert.deepEqual(await search({ pattern: "other", glob: "src/short.js" }), {
        hits: ["src/short.js:2: const other = 2;"], truncated: false,
    });
    assert.match((await search({ pattern: "[" })).error, /Search failed/u);
});

test("both tools share a byte budget and emit exhaustion only once", async (t) => {
    const repoDir = await fixture(t);
    const { search } = makeTools(repoDir);
    const allowance = jsonBytes(await search({ pattern: "other" }));
    const limits = [];
    const shared = makeTools(repoDir, createToolBudget(allowance, (limit) => limits.push(limit)));
    assert.equal((await shared.search({ pattern: "other" })).hits.length, 1);
    assert.deepEqual(await shared.read({ path: "src/short.js" }), { error: TOOL_BUDGET_ERROR });
    assert.deepEqual(await shared.search({ pattern: "needle" }), { error: TOOL_BUDGET_ERROR });
    assert.equal(limits.length, 1);
    assert.equal(limits[0].used, allowance);
});

test("the map lists source line counts and package scripts without excluded paths", async (t) => {
    const map = await buildRepoMap(await fixture(t));
    assert.match(map, /src\/short\.js \(2 lines\)/u);
    assert.match(map, /src\/empty\.js \(0 lines\)/u);
    assert.match(map, /package\.json.*scripts:.*"test":"node --test"/u);
    assert.doesNotMatch(map, /\.lock|package-lock|dist\/|coverage\/|node_modules\/|escape|alias|\.env/u);
});
