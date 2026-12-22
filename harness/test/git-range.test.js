import assert from "node:assert/strict";
import { test } from "node:test";
import { readPatches } from "../lib/git-range.js";
import { gitFixture } from "./fixtures/report-agent.js";

const token = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");

test("readPatches keeps each commit's added text after a later commit removes it", async (t) => {
    const { repoDir, startCommit, commit } = await gitFixture(t, { "keep.js": "keep\n" }, { "leak.js": `${token}\n` });
    const head = await commit({ "leak.js": "clean\n" }, "Remove the token");
    const patches = await readPatches(repoDir, startCommit, head);
    assert.ok(patches.includes(`+${token}\n`));
    assert.ok(patches.includes(`-${token}\n`));
    assert.doesNotMatch(patches, /^(?:commit|Author|Date): /mu);
});

test("readPatches shows a file that .gitattributes marks as binary", async (t) => {
    const { repoDir, startCommit, headCommit } = await gitFixture(t, {}, { ".gitattributes": "secret.txt -diff\n", "secret.txt": `${token}\n` });
    assert.ok((await readPatches(repoDir, startCommit, headCommit)).includes(`+${token}\n`));
});

test("readPatches rejects references that are options", async (t) => {
    const { repoDir, headCommit } = await gitFixture(t, {}, { "a.js": "a\n" });
    await assert.rejects(readPatches(repoDir, "--help", headCommit));
});
