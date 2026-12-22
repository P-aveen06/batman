import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import {
    clearStaleLocks, commitStep, commitsSince, createAskpass, ensureClone, ensureIntegrationBranch, findTrailerCommit, gitIn, headSha, prepareBranch, pushBranch, resetTo,
    trackedRemoteSha,
} from "../lib/git.js";
import { createRunLog } from "../lib/run-log.js";
import { assertProcessStopped } from "./fixtures/assert-process-stopped.js";

const TOKEN = "fixture-ghp-deliberately-not-real-129ff6";
const BRANCH = "agent/task-42";
const REF = `refs/heads/${BRANCH}`;
const SECRET_KEYS = ["SONAR_TOKEN", "OPENCODE_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "HARNESS_TOKEN", "NIGHTSHIFT_GIT_TOKEN"];
const REAL_GIT = process.env.PATH.split(delimiter).map((dir) => resolve(dir, "git")).find((file) => existsSync(file));

function git(cwd, ...args) {
    const env = args[0] === "commit" ? {
        ...process.env,
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@localhost",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@localhost",
    } : process.env;
    return execFileSync(REAL_GIT, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fixture(t) {
    assert.ok(REAL_GIT, "Git must be installed to run the harness Git tests");
    const root = mkdtempSync(join(tmpdir(), "nightshift-git-"));
    const runFile = join(root, "run-log.jsonl");
    const log = createRunLog({ file: runFile, sha: "git-fixture", secrets: [TOKEN] });
    log.info("harness_start", { details: { fixture: "git" } });
    t.after(() => {
        try {
            const text = readFileSync(runFile, "utf8");
            assert.ok(!text.includes(TOKEN), "fixture token must not appear in the run log");
            const lines = text.trim().split("\n").map((line) => JSON.parse(line));
            assert.equal(lines[0].event, "harness_start");
            assert.ok(lines.every(({ sha }) => sha === "git-fixture"));
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
    const remote = join(root, "remote.git");
    const seed = join(root, "seed");
    const workspace = join(root, "workspace");
    git(root, "init", "--bare", "--initial-branch=main", remote);
    git(root, "init", "--initial-branch=main", seed);
    writeFileSync(join(seed, "README.md"), "original\n");
    writeFileSync(join(seed, "old.txt"), "delete me\n");
    git(seed, "add", "-A");
    git(seed, "commit", "--no-gpg-sign", "-m", "seed");
    git(seed, "push", remote, "main");
    git(seed, "switch", "-c", "agent/integration");
    git(seed, "push", remote, "agent/integration");
    const startCommit = git(seed, "rev-parse", "HEAD");
    const clone = (askpass) => ensureClone({ repoUrl: remote, workspace, askpass });
    return { root, remote, seed, workspace, startCommit, clone, log };
}

async function startBranch(t) {
    const f = fixture(t);
    await f.clone();
    await prepareBranch({ workspace: f.workspace, cardId: 42, attempt: 1 });
    return f;
}

async function writeStep(workspace, stepId, text = stepId) {
    writeFileSync(join(workspace, "README.md"), `${text}\n`);
    return commitStep({ workspace, stepId, message: `Step ${stepId}` });
}

test("clones once, starts at origin/integration, and prefers a local then tracked branch on retry", async (t) => {
    const { workspace, remote, seed, startCommit, clone } = fixture(t);
    git(seed, "commit", "--allow-empty", "--no-gpg-sign", "-m", "prior remote attempt");
    const prior = git(seed, "rev-parse", "HEAD");
    git(seed, "push", remote, `HEAD:${REF}`);
    assert.equal(await clone(), workspace);
    assert.equal(git(workspace, "config", "--local", "--get", "core.sharedRepository"), "group");
    assert.equal(await trackedRemoteSha(workspace, BRANCH), prior);
    assert.deepEqual(await prepareBranch({ workspace, cardId: 42, attempt: 1 }), { branch: BRANCH, startCommit });
    assert.equal(await headSha(workspace), startCommit);
    const local = await writeStep(workspace, "retry-local");
    git(seed, "push", remote, "agent/integration");
    git(workspace, "config", "--local", "--unset", "core.sharedRepository");
    assert.equal(await clone(), workspace);
    assert.equal(git(workspace, "config", "--local", "--get", "core.sharedRepository"), "group");
    assert.equal(git(workspace, "rev-parse", "origin/agent/integration"), prior);
    assert.equal(await headSha(workspace), local);
    git(workspace, "switch", "main");
    assert.deepEqual(await prepareBranch({ workspace, cardId: 42, attempt: 2 }), { branch: BRANCH, startCommit: local });
    assert.equal(await headSha(workspace), local);
    git(workspace, "switch", "main");
    git(workspace, "branch", "-D", BRANCH);
    assert.deepEqual(await prepareBranch({ workspace, cardId: 42, attempt: 2 }), { branch: BRANCH, startCommit: prior });
    assert.equal(await headSha(workspace), prior);
    await assert.rejects(prepareBranch({ workspace, cardId: 123, attempt: 2 }), /Git switch failed/u);
});

function excludeNodeModules(workspace) {
    mkdirSync(join(workspace, ".git", "info"), { recursive: true });
    writeFileSync(join(workspace, ".git", "info", "exclude"), "node_modules/\n");
}

function leftEdits(workspace) {
    writeFileSync(join(workspace, "README.md"), "conflicting edit\n");
    writeFileSync(join(workspace, "old.txt"), "edited\n");
    writeFileSync(join(workspace, "staged.txt"), "staged\n");
    git(workspace, "add", "staged.txt");
    writeFileSync(join(workspace, "untracked.txt"), "untracked\n");
    mkdirSync(join(workspace, ".nightshift"));
    writeFileSync(join(workspace, ".nightshift", "record"), "state\n");
    mkdirSync(join(workspace, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(workspace, "node_modules", "pkg", "index.js"), "installed\n");
}

function assertLeftEditsDiscarded(workspace, readme) {
    assert.equal(readFileSync(join(workspace, "README.md"), "utf8"), readme);
    assert.equal(readFileSync(join(workspace, "old.txt"), "utf8"), "delete me\n");
    assert.ok(!existsSync(join(workspace, "staged.txt")));
    assert.ok(!existsSync(join(workspace, "untracked.txt")));
    assert.equal(readFileSync(join(workspace, ".nightshift", "record"), "utf8"), "state\n");
    assert.equal(readFileSync(join(workspace, "node_modules", "pkg", "index.js"), "utf8"), "installed\n");
    assert.equal(git(workspace, "status", "--porcelain"), "?? .nightshift/");
}

test("attempt 1 discards leftover edits, even one that blocks the switch, and starts at the integration tip", async (t) => {
    const { workspace, startCommit } = await startBranch(t);
    excludeNodeModules(workspace);
    await writeStep(workspace, "card-one");
    leftEdits(workspace);
    assert.deepEqual(await prepareBranch({ workspace, cardId: 42, attempt: 1 }), { branch: BRANCH, startCommit });
    assert.equal(git(workspace, "rev-parse", REF), startCommit);
    assertLeftEditsDiscarded(workspace, "original\n");
});

test("attempt 2 switches back to the card's branch, keeps its commits, and discards leftover edits", async (t) => {
    const { workspace, startCommit } = await startBranch(t);
    excludeNodeModules(workspace);
    const one = await writeStep(workspace, "card-one");
    const two = await writeStep(workspace, "card-two");
    git(workspace, "switch", "main");
    leftEdits(workspace);
    assert.deepEqual(await prepareBranch({ workspace, cardId: 42, attempt: 2 }), { branch: BRANCH, startCommit: two });
    assert.equal(git(workspace, "rev-parse", REF), two);
    assert.deepEqual(await commitsSince({ workspace, startCommit }), [
        { sha: one, subject: "Step card-one" }, { sha: two, subject: "Step card-two" },
    ]);
    assertLeftEditsDiscarded(workspace, "card-two\n");
});

test("commits all worktree changes except internal data and finds only exact, newest trailers in the range", async (t) => {
    const { workspace, startCommit } = await startBranch(t);
    mkdirSync(join(workspace, ".nightshift"));
    writeFileSync(join(workspace, ".nightshift", "journal.jsonl"), "internal\n");
    git(workspace, "add", ".nightshift");
    assert.equal(await commitStep({ workspace, stepId: "01-fix", message: "Empty" }), null);
    git(workspace, "config", "author.name", "Not the harness");
    git(workspace, "config", "committer.email", "not-harness@localhost");
    rmSync(join(workspace, "old.txt"));
    writeFileSync(join(workspace, "new.txt"), "added\n");
    const one = await writeStep(workspace, "01-fix", "first");
    assert.equal(await gitIn(workspace, ["show", "-s", "--format=%an <%ae>%n%cn <%ce>", one]),
        "nightshift-harness <harness@localhost>\nnightshift-harness <harness@localhost>\n");
    assert.deepEqual(git(workspace, "diff-tree", "--no-commit-id", "--name-status", "-r", one).split("\n"),
        ["M\tREADME.md", "A\tnew.txt", "D\told.txt"]);
    const two = await writeStep(workspace, "01-fix", "second");
    const alternate = await writeStep(workspace, "01-fix-extra");
    git(workspace, "commit", "--no-gpg-sign", "--allow-empty", "-m", "A body with a false match",
        "-m", "Nightshift-Step: 01-fix\nNot a trailer block.", "-m", "nightshift-step: 01-fix");
    const bodyOnly = await headSha(workspace);
    assert.equal(await findTrailerCommit({ workspace, startCommit, stepId: "01-fix" }), two);
    assert.equal(await findTrailerCommit({ workspace, startCommit: two, stepId: "01-fix" }), null);
    assert.equal(await findTrailerCommit({ workspace, startCommit, stepId: "01-fix-extra" }), alternate);
    assert.deepEqual(await commitsSince({ workspace, startCommit }), [
        { sha: one, subject: "Step 01-fix" }, { sha: two, subject: "Step 01-fix" },
        { sha: alternate, subject: "Step 01-fix-extra" }, { sha: bodyOnly, subject: "A body with a false match" },
    ]);
    assert.deepEqual(await commitsSince({ workspace, startCommit: bodyOnly }), []);
    assert.equal(readFileSync(join(workspace, ".nightshift", "journal.jsonl"), "utf8"), "internal\n");
});

test("rolls back history, staged changes, and untracked files while retaining .nightshift", async (t) => {
    const { workspace, startCommit } = await startBranch(t);
    await writeStep(workspace, "rollback");
    writeFileSync(join(workspace, "README.md"), "partial work\n");
    git(workspace, "add", "README.md");
    for (const name of [".nightshift", "untracked"]) {
        mkdirSync(join(workspace, name));
        writeFileSync(join(workspace, name, "record"), "state\n");
    }
    await resetTo({ workspace, sha: startCommit });
    assert.equal(await headSha(workspace), startCommit);
    assert.equal(readFileSync(join(workspace, "README.md"), "utf8"), "original\n");
    assert.equal(readFileSync(join(workspace, ".nightshift", "record"), "utf8"), "state\n");
    assert.ok(!existsSync(join(workspace, "untracked")));
    assert.equal(git(workspace, "status", "--porcelain"), "?? .nightshift/");
});

test("pushes with an empty or exact lease, skips an already-published HEAD, and rejects remote drift", async (t) => {
    const { workspace, remote, seed, startCommit } = await startBranch(t);
    const publish = (expectedRemoteSha) => pushBranch({ workspace, branch: BRANCH, expectedRemoteSha, allowedRepo: remote });
    const first = await writeStep(workspace, "push-first");
    assert.equal(await trackedRemoteSha(workspace, BRANCH), null);
    assert.equal(await publish(null), first);
    assert.equal(git(remote, "rev-parse", REF), first);
    assert.equal(await trackedRemoteSha(workspace, BRANCH), first);
    assert.equal(await publish(startCommit), first);
    git(seed, "commit", "--allow-empty", "--no-gpg-sign", "-m", "remote drift");
    const drift = git(seed, "rev-parse", "HEAD");
    git(seed, "push", "--force", remote, `HEAD:${REF}`);
    const second = await writeStep(workspace, "push-second");
    await assert.rejects(publish(first), /force-with-lease expectation failed/u);
    await assert.rejects(publish(null), /force-with-lease expectation failed/u);
    assert.equal(git(remote, "rev-parse", REF), drift);
    git(workspace, "fetch", "origin");
    assert.equal(await trackedRemoteSha(workspace, BRANCH), drift);
    assert.equal(await publish(drift), second);
    assert.equal(git(remote, "rev-parse", REF), second);
});

test("rejects non-agent targets and raw, rewritten, or additional origin URLs", async (t) => {
    const { root, workspace, remote } = await startBranch(t);
    const wrong = join(root, "wrong.git");
    const publish = (branch = BRANCH, allowedRepo = remote) => pushBranch({ workspace, branch, allowedRepo });
    await assert.rejects(publish("main"), /branch must start with agent\//u);
    await assert.rejects(publish("agent/task-42..oops"), /check-ref-format/u);
    await assert.rejects(publish(BRANCH, wrong), /origin repository does not match/u);
    git(workspace, "config", "remote.origin.pushurl", wrong);
    await assert.rejects(publish(), /origin repository does not match/u);
    git(workspace, "config", "--unset", "remote.origin.pushurl");
    git(workspace, "config", "--add", "remote.origin.url", remote);
    await assert.rejects(publish(), /origin repository does not match/u);
    git(workspace, "config", "--replace-all", "remote.origin.url", remote);
    git(workspace, "config", `url.${wrong}.pushInsteadOf`, remote);
    await assert.rejects(publish(), /effective origin repository does not match/u);
    git(workspace, "config", "--unset", `url.${wrong}.pushInsteadOf`);
    git(workspace, "config", `url.${wrong}.insteadOf`, remote);
    await assert.rejects(publish(), /effective origin repository does not match/u);
    assert.equal(git(remote, "ls-remote", ".", REF), "");
});

function installGitStub(t, root) {
    const bin = join(root, "stub-bin");
    const invocations = join(root, "git-invocations.jsonl");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const { execFileSync, spawnSync } = require('node:child_process');
const argv = process.argv.slice(2);
const env = process.env;
const auth = Boolean(env.GIT_ASKPASS);
const ask = (prompt) => execFileSync(env.GIT_ASKPASS, [prompt], { encoding: 'utf8' }).trim();
appendFileSync(${JSON.stringify(invocations)}, JSON.stringify({
    argv, gitKeys: Object.keys(env).filter((name) => /^GIT_/.test(name)).sort(),
    secrets: ${JSON.stringify(SECRET_KEYS)}.filter((key) => Boolean(env[key])),
    auth, valid: auth && env.GIT_TERMINAL_PROMPT === '0' && ask('Username for fixture') === 'x-access-token' &&
        ask('Password for fixture') === env.NIGHTSHIFT_GIT_TOKEN,
}) + '\\n');
if (auth && env.FIXTURE_GIT_FAIL === 'yes' && argv.includes('push')) {
    process.stderr.write('child diagnostic: ' + env.NIGHTSHIFT_GIT_TOKEN);
    process.exit(17);
}
process.exit(spawnSync(${JSON.stringify(REAL_GIT)}, argv, { stdio: 'inherit' }).status ?? 1);
`, { mode: 0o700 });
    const overrides = Object.fromEntries([...SECRET_KEYS, "GIT_CONFIG_COUNT", "GIT_DIR", "GIT_ASKPASS", "GIT_TERMINAL_PROMPT"]
        .map((key) => [key, `ambient-${key}`]));
    Object.assign(overrides, { PATH: `${bin}:${process.env.PATH}`, FIXTURE_GIT_FAIL: "yes" });
    const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    Object.assign(process.env, overrides);
    return () => readFileSync(invocations, "utf8");
}

test("askpass is private, never puts its token in argv or errors, and runs only for authenticated Git calls", async (t) => {
    const { root, remote, workspace, clone, log } = fixture(t);
    const askpass = await createAskpass({ dataDir: join(root, "private files"), token: TOKEN });
    assert.equal(statSync(askpass.scriptPath).mode & 0o777, 0o700);
    assert.ok(!readFileSync(askpass.scriptPath, "utf8").includes(TOKEN));
    assert.ok(!JSON.stringify(askpass).includes(TOKEN));
    const read = installGitStub(t, root);
    await clone(askpass);
    await clone(askpass);
    await prepareBranch({ workspace, cardId: 42, attempt: 1 });
    const head = await writeStep(workspace, "authenticated-push");
    const publish = (expectedRemoteSha) => pushBranch({ workspace, branch: BRANCH, allowedRepo: remote, askpass, expectedRemoteSha });
    await assert.rejects(publish(null), (err) => {
        assert.equal(err.message, "Git push failed (exit 17)");
        assert.ok(!String(err.stack).includes(TOKEN));
        assert.equal(err.cause, undefined);
        log.error("step_failed", { details: { error: err.message } });
        return true;
    });
    process.env.FIXTURE_GIT_FAIL = "no";
    assert.equal(await publish(null), head);
    assert.equal(await publish(head), head);
    await assert.rejects(ensureClone({ repoUrl: `https://x:${TOKEN}@github.com/org/repo.git`, workspace, askpass }), /Invalid Git repository URL/u);
    const text = read();
    assert.ok(!text.includes(TOKEN));
    const calls = text.trim().split("\n").map((line) => JSON.parse(line));
    const authenticated = calls.filter(({ auth }) => auth);
    assert.deepEqual(authenticated.map(({ argv }) => argv[6]), ["clone", "fetch", "ls-remote", "push", "ls-remote", "push", "ls-remote"]);
    for (const call of authenticated) {
        assert.ok(call.valid);
        assert.deepEqual(call.gitKeys, ["GIT_ASKPASS", "GIT_TERMINAL_PROMPT"]);
        assert.deepEqual(call.secrets, ["NIGHTSHIFT_GIT_TOKEN"]);
    }
    for (const call of calls.filter(({ auth }) => !auth)) {
        assert.deepEqual(call.gitKeys, ["GIT_TERMINAL_PROMPT"]);
        assert.deepEqual(call.secrets, []);
    }
    const push = authenticated.find(({ argv }) => argv.includes("push"));
    assert.ok(push.argv.includes(`--force-with-lease=${REF}:`));
    assert.ok(push.argv.includes(`HEAD:${REF}`));
});

test("ensureIntegrationBranch creates a missing integration branch from main and pushes it", async (t) => {
    const { workspace, remote, seed, clone } = fixture(t);
    git(seed, "push", remote, ":refs/heads/agent/integration");
    await clone();
    await ensureIntegrationBranch({ workspace, integrationBranch: "agent/integration", baseBranch: "main", allowedRepo: remote });
    assert.equal(git(remote, "rev-parse", "refs/heads/agent/integration"), git(remote, "rev-parse", "refs/heads/main"));
    await ensureIntegrationBranch({ workspace, integrationBranch: "agent/integration", baseBranch: "main", allowedRepo: remote });
    assert.equal(git(remote, "rev-parse", "refs/heads/agent/integration"), git(remote, "rev-parse", "refs/heads/main"));
});

test("ensureIntegrationBranch merges an advanced main into the integration branch with a merge commit", async (t) => {
    const { workspace, remote, seed, clone } = fixture(t);
    const before = git(remote, "rev-parse", "refs/heads/agent/integration");
    git(seed, "switch", "main");
    writeFileSync(join(seed, "main-only.txt"), "landed on main\n");
    git(seed, "add", "-A");
    git(seed, "commit", "--no-gpg-sign", "-m", "Main moves on");
    git(seed, "push", remote, "main");
    await clone();
    await ensureIntegrationBranch({ workspace, integrationBranch: "agent/integration", baseBranch: "main", allowedRepo: remote });
    const after = git(remote, "rev-parse", "refs/heads/agent/integration");
    assert.notEqual(after, before);
    assert.equal(git(remote, "rev-list", "--parents", "-n", "1", after).split(" ").length, 3);
    assert.equal(git(remote, "rev-parse", "refs/heads/main"), git(remote, "rev-parse", `${after}^2`));
    assert.equal(await headSha(workspace), after);
});

test("ensureIntegrationBranch aborts a conflicting merge with IntegrationConflictError and leaves the remote alone", async (t) => {
    const { workspace, remote, seed, clone } = fixture(t);
    writeFileSync(join(seed, "README.md"), "integration side\n");
    git(seed, "add", "-A");
    git(seed, "commit", "--no-gpg-sign", "-m", "Integration edits README");
    git(seed, "push", remote, "agent/integration");
    const before = git(remote, "rev-parse", "refs/heads/agent/integration");
    git(seed, "switch", "main");
    writeFileSync(join(seed, "README.md"), "main side\n");
    git(seed, "add", "-A");
    git(seed, "commit", "--no-gpg-sign", "-m", "Main edits README");
    git(seed, "push", remote, "main");
    await clone();
    await assert.rejects(ensureIntegrationBranch({ workspace, integrationBranch: "agent/integration", baseBranch: "main", allowedRepo: remote }),
        { name: "IntegrationConflictError", message: "Integration branch conflicts with main; needs you" });
    assert.equal(git(remote, "rev-parse", "refs/heads/agent/integration"), before);
    assert.equal(git(workspace, "status", "--porcelain"), "");
});

test("ensureIntegrationBranch refuses an integration branch outside the agent namespace", async (t) => {
    const { workspace, remote, clone } = fixture(t);
    await clone();
    await assert.rejects(ensureIntegrationBranch({ workspace, integrationBranch: "main", baseBranch: "main", allowedRepo: remote }), /agent\//u);
});

// Puts a fake `git` first on PATH for the rest of the test, so that a Git inspection runs the given script.
function stubGit(t, root, script) {
    const bin = mkdtempSync(join(root, "stub-"));
    writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    const previous = process.env.PATH;
    t.after(() => { process.env.PATH = previous; });
    process.env.PATH = `${bin}${delimiter}${previous}`;
}

test("a Git inspection that hangs is stopped at its limit, and its process does not outlive it", async (t) => {
    const { root, workspace, clone } = fixture(t);
    await clone();
    const pidFile = join(root, "hung-git.pid");
    stubGit(t, root, `echo $$ > '${pidFile}'\nexec sleep 300`);
    await assert.rejects(gitIn(workspace, ["log", "-1"], { timeoutMs: 200 }),
        { name: "CommandTimeoutError", message: "Git inspection was stopped after 200 ms" });
    await assertProcessStopped(Number(readFileSync(pidFile, "utf8")));
});

test("a Git inspection whose output passes the 16 MiB cap is stopped and fails without an exit status", async (t) => {
    const { root, workspace, clone } = fixture(t);
    await clone();
    stubGit(t, root, "exec yes");
    await assert.rejects(gitIn(workspace, ["log"]), { message: "Git inspection failed" });
});

test("clearStaleLocks removes a repository's stale lock files, counts them, and leaves the repository usable", async (t) => {
    const { workspace, clone } = fixture(t);
    await clone();
    const gitDir = join(workspace, ".git");
    const locks = ["index.lock", "HEAD.lock", join("refs", "heads", "agent", "task-42.lock"), join("logs", "refs", "heads", "main.lock")]
        .map((name) => join(gitDir, name));
    for (const lock of locks) {
        mkdirSync(dirname(lock), { recursive: true });
        writeFileSync(lock, "");
    }
    assert.throws(() => git(workspace, "commit", "--allow-empty", "--no-gpg-sign", "-m", "blocked"));
    assert.equal(await clearStaleLocks(workspace), 4);
    assert.ok(locks.every((lock) => !existsSync(lock)));
    assert.equal(await clearStaleLocks(workspace), 0);
    git(workspace, "commit", "--allow-empty", "--no-gpg-sign", "-m", "usable again");
    assert.equal(git(workspace, "log", "-1", "--format=%s"), "usable again");
    assert.ok(existsSync(join(gitDir, "config")));
});

test("clearStaleLocks does not follow links out of the repository", async (t) => {
    const { root, workspace, clone } = fixture(t);
    await clone();
    const gitDir = join(workspace, ".git");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "victim.lock"), "");
    writeFileSync(join(outside, "target.txt"), "");
    symlinkSync(outside, join(gitDir, "refs", "linked"));
    symlinkSync(join(outside, "target.txt"), join(gitDir, "HEAD.lock"));
    assert.equal(await clearStaleLocks(workspace), 0);
    assert.ok(existsSync(join(outside, "victim.lock")));
    assert.ok(existsSync(join(outside, "target.txt")));
    assert.ok(lstatSync(join(gitDir, "HEAD.lock")).isSymbolicLink());
});

test("clearStaleLocks does nothing when .git is a link or the folder is not a repository", async (t) => {
    const { root } = fixture(t);
    const real = join(root, "real-git");
    mkdirSync(real);
    writeFileSync(join(real, "index.lock"), "");
    const linked = join(root, "linked");
    mkdirSync(linked);
    symlinkSync(real, join(linked, ".git"));
    assert.equal(await clearStaleLocks(linked), 0);
    assert.equal(await clearStaleLocks(join(root, "not-a-repository")), 0);
    assert.ok(existsSync(join(real, "index.lock")));
});

// Loopback only, and no proxy in the way: a refused connection is then the only failure.
async function withLoopbackOnly(run) {
    const names = Object.keys(process.env).filter((name) => /^(?:https?|all|no)_proxy$/iu.test(name));
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    for (const name of names) delete process.env[name];
    process.env.NO_PROXY = "127.0.0.1";
    try {
        return await run();
    } finally {
        delete process.env.NO_PROXY;
        Object.assign(process.env, saved);
    }
}

test("a clone whose host refuses the connection is a transient failure, and a missing local repository is not", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "nightshift-git-network-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    await withLoopbackOnly(() => assert.rejects(
        ensureClone({ repoUrl: "https://127.0.0.1:1/owner/repo.git", workspace: join(root, "clone") }),
        { name: "GitCommandError", failureKind: "transient", source: "git" },
    ));
    await assert.rejects(ensureClone({ repoUrl: join(root, "missing.git"), workspace: join(root, "missing") }),
        { name: "GitCommandError", failureKind: null, source: "git" });
});
