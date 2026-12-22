import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { installDependencies } from "../lib/install-dependencies.js";
import { cardStopped, cleanWorkspace, removeDependencies, sweepWorkspaces } from "../lib/workspace-cleanup.js";
import { assertWritableForInstall } from "../lib/workspace-permissions.js";

const SKIP_AS_ROOT = "root ignores directory permissions";
const permissionDenied = (error) => ["EACCES", "EPERM"].includes(error.code);

function scratch(t) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-cleanup-"));
    t.after(() => {
        unlockTree(dir);
        rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

function write(root, path, text = "") {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
}

function present(path) {
    try {
        lstatSync(path);
        return true;
    } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
    }
}

// Gives every folder under dir its owner bits back, so a test can leave unreadable folders behind and still delete them.
function unlockTree(dir) {
    chmodSync(dir, 0o755);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) unlockTree(join(dir, entry.name));
    }
}

function installModules(workspace) {
    write(workspace, "node_modules/pkg/index.js");
    write(workspace, "web/node_modules/pkg/index.js");
}

// Vitest run as another user leaves node_modules/.vitest unreadable to the harness user.
function unreadableVitest(folder) {
    const vitest = join(folder, "node_modules", ".vitest");
    write(vitest, "state.json");
    chmodSync(vitest, 0o000);
}

const leftovers = (workspace) => join(dirname(workspace), ".leftovers");

function recorder() {
    const events = [];
    const record = (level) => (event, fields) => events.push({ level, event, ...fields });
    return { events, info: record("info"), warn: record("warn") };
}

test("removeDependencies deletes root and nested node_modules and keeps the rest of the workspace", async (t) => {
    const ws = join(scratch(t), "card-1");
    write(ws, "package.json", "{}");
    write(ws, "src/index.js", "code");
    write(ws, "node_modules/a/index.js");
    write(ws, "web/node_modules/b/index.js");
    write(ws, "server/src/node_modules/c.js");
    write(ws, ".git/node_modules/keep.txt");
    write(ws, ".nightshift/install.sha", "hash\n");
    write(ws, ".nightshift/state.json", "{}");
    write(ws, ".nightshift/node_modules/keep.txt");

    assert.equal((await removeDependencies(ws)).removed, 3);
    for (const path of ["node_modules", "web/node_modules", "server/src/node_modules", ".nightshift/install.sha"]) {
        assert.equal(present(join(ws, path)), false, path);
    }
    for (const path of ["package.json", "src/index.js", ".git/node_modules/keep.txt", ".nightshift/state.json", ".nightshift/node_modules/keep.txt"]) {
        assert.equal(present(join(ws, path)), true, path);
    }
});

test("a symlink named node_modules is unlinked and its target is left alone", async (t) => {
    const root = scratch(t);
    const ws = join(root, "card-2");
    const target = join(root, "shared");
    write(target, "keep.txt", "shared");
    mkdirSync(join(ws, "server"), { recursive: true });
    symlinkSync(target, join(ws, "server", "node_modules"));

    assert.equal((await removeDependencies(ws)).removed, 1);
    assert.equal(present(join(ws, "server", "node_modules")), false);
    assert.ok(existsSync(join(target, "keep.txt")));
});

test("symlinks that are not named node_modules are not followed, even inside node_modules", async (t) => {
    const root = scratch(t);
    const ws = join(root, "card-3");
    const outside = join(root, "outside");
    write(outside, "node_modules/keep.txt", "outside");
    write(ws, "node_modules/x.js");
    symlinkSync(outside, join(ws, "linked"));
    symlinkSync(outside, join(ws, "node_modules", "inner"));

    assert.equal((await removeDependencies(ws)).removed, 1);
    assert.equal(present(join(ws, "node_modules")), false);
    assert.equal(present(join(ws, "linked")), true);
    assert.ok(existsSync(join(outside, "node_modules", "keep.txt")));
});

test("a missing workspace removes nothing and is not created", async (t) => {
    const ws = join(scratch(t), "card-4");
    assert.equal((await removeDependencies(ws)).removed, 0);
    assert.equal(present(ws), false);
});

test("a folder that cannot be deleted does not stop the others, and the stamp is still removed", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const ws = join(scratch(t), "card-5");
    write(ws, "node_modules/locked/file.js");
    write(ws, "web/node_modules/b.js");
    write(ws, ".nightshift/install.sha", "hash\n");
    chmodSync(join(ws, "node_modules", "locked"), 0o555);

    // The unreadable node_modules is moved out of the workspace instead of failing the clean-up.
    assert.equal((await removeDependencies(ws)).removed, 2);
    assert.equal(present(join(ws, "node_modules")), false);
    assert.equal(present(join(ws, "web", "node_modules")), false);
    assert.equal(present(join(ws, ".nightshift", "install.sha")), false);
    const moved = readdirSync(leftovers(ws));
    assert.equal(moved.length, 1);
    assert.equal(present(join(leftovers(ws), moved[0], "locked", "file.js")), true);
});

test("after removeDependencies the next installDependencies runs the installer again", async (t) => {
    const ws = join(scratch(t), "card-6");
    write(ws, "package-lock.json", "{}");
    write(ws, "src/index.js");
    let installs = 0;
    const install = async (_command, workspace) => {
        installs++;
        mkdirSync(join(workspace, "node_modules"), { recursive: true });
        return { pass: true, output: "" };
    };
    await installDependencies(ws, "npm ci", install);
    await installDependencies(ws, "npm ci", install);
    assert.equal(installs, 1);

    await removeDependencies(ws);
    assert.equal(present(join(ws, "node_modules")), false);
    await installDependencies(ws, "npm ci", install);
    assert.equal(installs, 2);
});

test("an unreadable node_modules is moved out of the workspace, at the root and in nested folders", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const ws = join(scratch(t), "card-7");
    write(ws, "src/index.js", "code");
    write(ws, "node_modules/pkg/index.js");
    write(ws, "web/node_modules/pkg/index.js");
    unreadableVitest(ws);
    unreadableVitest(join(ws, "web"));

    assert.equal((await removeDependencies(ws)).removed, 2);
    assert.equal(present(join(ws, "node_modules")), false);
    assert.equal(present(join(ws, "web", "node_modules")), false);
    assert.equal(present(join(ws, "src", "index.js")), true);
    const moved = readdirSync(leftovers(ws));
    assert.equal(moved.length, 2);
    for (const name of moved) {
        assert.equal(present(join(leftovers(ws), name, ".vitest")), true, name);
    }
});

test("after an unreadable node_modules is moved aside, the install preflight passes and the installer runs", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const ws = join(scratch(t), "card-8");
    write(ws, "package-lock.json", "{}");
    write(ws, "src/index.js");
    let installs = 0;
    const install = async (_command, workspace) => {
        installs++;
        write(workspace, "node_modules/pkg/index.js");
        return { pass: true, output: "" };
    };
    await installDependencies(ws, "npm ci", install);
    unreadableVitest(ws);
    await assert.rejects(assertWritableForInstall(ws), /not group-writable/u);

    assert.equal((await removeDependencies(ws)).removed, 1);
    await assertWritableForInstall(ws);
    await installDependencies(ws, "npm ci", install);
    assert.equal(installs, 2);
});

test("two clean-ups in a row each move their own unreadable folder, without a name clash", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const ws = join(scratch(t), "card-9");
    write(ws, "node_modules/pkg/index.js");
    unreadableVitest(ws);
    assert.equal((await removeDependencies(ws)).removed, 1);

    write(ws, "node_modules/pkg/index.js");
    unreadableVitest(ws);
    assert.equal((await removeDependencies(ws)).removed, 1);
    const moved = readdirSync(leftovers(ws));
    assert.equal(moved.length, 2);
    for (const name of moved) {
        assert.equal(present(join(leftovers(ws), name, ".vitest")), true, name);
    }
});

test("only the unreadable folder is left after a clean-up, however large node_modules is", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const ws = join(scratch(t), "card-12");
    for (let index = 0; index < 200; index++) write(ws, `node_modules/pkg-${index}/lib/index.js`, "code");
    unreadableVitest(ws);

    assert.deepEqual(await removeDependencies(ws), { removed: 1, kept: 1 });
    const [moved] = readdirSync(leftovers(ws));
    assert.deepEqual(readdirSync(join(leftovers(ws), moved)), [".vitest"]);
    assert.deepEqual(readdirSync(ws), [], "nothing is left for lint, tests or Sonar to scan");
});

test("a sweep clears folders that an earlier version moved into .nightshift, and keeps logs, traces, journals and the current card", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const dataDir = scratch(t);
    const aside = (id) => `workspaces/card-${id}/.nightshift/node_modules-old`;
    for (const id of [1, 2]) {
        write(dataDir, `${aside(id)}/pkg/index.js`, "code");
        write(dataDir, `workspaces/card-${id}/.nightshift/plan.json`, "{}");
        write(dataDir, `${aside(id)}/.vitest/state.json`);
        chmodSync(join(dataDir, aside(id), ".vitest"), 0o000);
    }
    const kept = ["state/run-log.jsonl", "state/logs/tirion.jsonl", "state/journal/card-1.jsonl", "state/traces/card-1/run.jsonl", "state/check-logs/card-1/run/F1.log"];
    for (const path of kept) write(dataDir, path, "kept");
    const cards = [1, 2].map((id) => ({ id, column: "in_pr", run_status: "done" }));
    const log = recorder();

    await sweepWorkspaces({ cards, dataDir, current: 2, signal: new AbortController().signal, log, secrets: [], reason: "disk_sweep" });

    assert.deepEqual(readdirSync(join(dataDir, "workspaces/card-1/.nightshift")), ["plan.json"]);
    const [left] = readdirSync(join(dataDir, "workspaces/.leftovers"));
    assert.deepEqual(readdirSync(join(dataDir, "workspaces/.leftovers", left)), [".vitest"]);
    assert.equal(present(join(dataDir, aside(2), "pkg", "index.js")), true);
    for (const path of kept) assert.equal(readFileSync(join(dataDir, path), "utf8"), "kept", path);
    assert.deepEqual(log.events, [
        { level: "info", event: "workspace_cleanup", card: 1, details: { removed: 1, reason: "disk_sweep" } },
    ]);
    await sweepWorkspaces({ cards, dataDir, current: 2, signal: new AbortController().signal, log, secrets: [], reason: "startup_sweep" });
    assert.equal(log.events.length, 1, "a cleared workspace is not reported again");
});

test("when an unreadable folder cannot be moved aside, removeDependencies still throws and removes the other folders", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const ws = join(scratch(t), "card-10");
    write(ws, "web/node_modules/pkg/index.js");
    unreadableVitest(ws);
    mkdirSync(leftovers(ws), { mode: 0o555 });

    await assert.rejects(removeDependencies(ws), permissionDenied);
    assert.equal(present(join(ws, "web", "node_modules")), false);
    assert.equal(present(join(ws, "node_modules", ".vitest")), true);
});

test("a symlinked leftovers folder is never followed, so nothing is moved to another place", async (t) => {
    if (process.getuid?.() === 0) return t.skip(SKIP_AS_ROOT);
    const root = scratch(t);
    const ws = join(root, "card-11");
    const outside = join(root, "outside");
    mkdirSync(outside);
    unreadableVitest(ws);
    symlinkSync(outside, leftovers(ws));

    await assert.rejects(removeDependencies(ws), permissionDenied);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(present(join(ws, "node_modules", ".vitest")), true);
});

test("cardStopped is true only for the stopped job results", () => {
    const cases = [
        [{ job: "build", outcome: "failed", to: "build" }, true],
        [{ job: "validation", outcome: "failed", to: "validation" }, true],
        [{ job: "ship", outcome: "failed", to: "in_pr" }, true],
        [{ job: "build", outcome: "failed", to: "on_hold" }, false],
        [{ job: "build", outcome: "failed", to: "on_hold", held: true }, false],
        [{ job: "ship", outcome: "done", to: "in_pr" }, true],
        [{ job: "ship", outcome: "done", to: "in_pr", held: true }, true],
        [{ job: "validation", outcome: "red", to: "on_hold" }, true],
        [{ job: "validation", outcome: "red", to: "on_hold", held: false }, true],
        [{ job: "validation", outcome: "red", to: "on_hold", held: true }, false],
        [{ job: "validation", outcome: "red", to: "build" }, false],
        [{ job: "build", outcome: "done", to: "validation" }, false],
        [{ job: "build", outcome: "done", to: "in_pr" }, false],
        [{ job: "validation", outcome: "done", to: "in_pr" }, false],
        [{ job: "build", outcome: "done", to: "build" }, false],
        [{ job: "build", outcome: "paused", to: "build" }, false],
        [{ job: "build", outcome: "lease_lost", to: "build" }, false],
        [{ job: "validation", outcome: "failed", to: "archive" }, false],
        [{ job: "validation", outcome: "failed", to: undefined }, false],
        [{ job: "ship", outcome: "done", to: undefined }, false],
    ];
    for (const [input, expected] of cases) {
        assert.equal(cardStopped(input), expected, JSON.stringify(input));
    }
});

test("sweepWorkspaces cleans stopped cards and keeps every other workspace", async (t) => {
    const dataDir = scratch(t);
    const workspace = (id) => join(dataDir, "workspaces", `card-${id}`);
    for (const id of [1, 2, 3, 4, 5, 6, 9]) installModules(workspace(id));
    const log = recorder();
    const cards = [
        { id: 1, column: "build", run_status: "needs_you" },
        { id: 2, column: "in_pr", run_status: "done" },
        { id: 3, column: "in_pr", run_status: "queued" },
        { id: 4, column: "build", run_status: "running" },
        { id: 5, column: "validation", run_status: "paused" },
        { id: 6, column: "build", run_status: "needs_you" },
        { id: 7, column: "build", run_status: "needs_you" },
    ];
    await sweepWorkspaces({ cards, dataDir, current: 6, signal: new AbortController().signal, log, secrets: [] });
    assert.deepEqual([1, 2].map((id) => present(join(workspace(id), "node_modules"))), [false, false]);
    assert.deepEqual([3, 4, 5, 6].map((id) => present(join(workspace(id), "node_modules"))), [true, true, true, true]);
    assert.equal(present(join(workspace(9), "node_modules")), true);
    assert.equal(present(workspace(7)), false);
    assert.deepEqual(log.events, [
        { level: "info", event: "workspace_cleanup", card: 1, details: { removed: 2, reason: "startup_sweep" } },
        { level: "info", event: "workspace_cleanup", card: 2, details: { removed: 2, reason: "startup_sweep" } },
    ]);
});

test("one failing or invalid card does not stop the rest of the sweep", async (t) => {
    const dataDir = scratch(t);
    const workspace = (id) => join(dataDir, "workspaces", `card-${id}`);
    installModules(workspace(1));
    installModules(workspace(2));
    // A directory where the install stamp belongs makes card 1 fail before anything is deleted.
    mkdirSync(join(workspace(1), ".nightshift", "install.sha"), { recursive: true });
    const log = recorder();
    const cards = [
        { id: 1, column: "build", run_status: "needs_you" },
        { id: "../escape", column: "build", run_status: "needs_you" },
        { id: 2, column: "in_pr", run_status: "done" },
    ];
    await sweepWorkspaces({ cards, dataDir, signal: new AbortController().signal, log, secrets: [] });
    assert.equal(present(join(workspace(1), "node_modules")), true);
    assert.equal(present(join(workspace(2), "node_modules")), false);
    assert.deepEqual(log.events.map(({ level, card }) => [level, card]), [["warn", 1], ["warn", "../escape"], ["info", 2]]);
});

test("sweepWorkspaces stops between cards once shutdown is signalled", async (t) => {
    const dataDir = scratch(t);
    installModules(join(dataDir, "workspaces", "card-1"));
    const controller = new AbortController();
    controller.abort();
    await sweepWorkspaces({
        cards: [{ id: 1, column: "build", run_status: "needs_you" }], dataDir, signal: controller.signal, log: recorder(), secrets: [],
    });
    assert.equal(present(join(dataDir, "workspaces", "card-1", "node_modules")), true);
});

test("a clean-up that belongs to a project tags its info and warn lines with the project", async (t) => {
    const dataDir = scratch(t);
    const workspace = (id) => join(dataDir, "workspaces", `card-${id}`);
    installModules(workspace(1));
    installModules(workspace(2));
    // A directory where the install stamp belongs makes card 2 fail before anything is deleted.
    mkdirSync(join(workspace(2), ".nightshift", "install.sha"), { recursive: true });
    const log = recorder();
    const options = { dataDir, reason: "startup_sweep", log, secrets: [] };
    await cleanWorkspace({ ...options, card: 1, project: "alpha" });
    await cleanWorkspace({ ...options, card: 2, project: "alpha" });
    assert.deepEqual(log.events.map(({ level, card, project }) => [level, card, project]), [["info", 1, "alpha"], ["warn", 2, "alpha"]]);
    assert.equal(present(join(workspace(1), "node_modules")), false);
});
