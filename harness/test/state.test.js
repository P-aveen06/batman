import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readHarnessConfig } from "../lib/config.js";
import { createState, stepsFingerprint } from "../lib/state.js";

function setup(t) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-state-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return { dir, state: createState(dir) };
}

test("persists current and manifests atomically without temporary files", async (t) => {
    const { dir, state } = setup(t);
    const current = { card: 42, threadId: "build-1", holder: "test", leaseEpoch: "epoch" };
    const manifest = { jobVersion: 1, stepsFingerprint: stepsFingerprint(["a", "b"]), invocations: 1 };
    assert.equal(state.readCurrent(), null);
    assert.equal(state.readManifest(42, "build-1"), null);
    state.writeCurrent(current);
    state.writeCurrent({ ...current, holder: "new" });
    state.writeManifest(42, "build-1", manifest);
    assert.deepEqual(state.readCurrent(), { ...current, holder: "new" });
    assert.deepEqual(state.readManifest(42, "build-1"), manifest);
    assert.deepEqual(readdirSync(join(dir, "state")).sort(), ["attempts", "current.json"]);
    assert.deepEqual(readdirSync(join(dir, "state", "attempts")), ["card-42-build-1.json"]);
    assert.notEqual(manifest.stepsFingerprint, stepsFingerprint(["b", "a"]));
    assert.match(manifest.stepsFingerprint, /^[0-9a-f]{64}$/u);
    state.clearCurrent();
    state.clearCurrent();
    assert.equal(state.readCurrent(), null);
    assert.ok(existsSync(state.workspaceFor(42)));
    assert.throws(() => state.workspaceFor("../other"), /identifier/u);
    assert.deepEqual(await state.journalFor(42).list({ taskId: "build", epochId: "build-1" }), []);
});

test("creates workspace directories with shared permissions despite a restrictive umask", (t) => {
    const { dir, state } = setup(t);
    const expected = join(dir, "workspaces", "card-42");
    const previousUmask = process.umask(0o077);
    try {
        assert.equal(state.workspaceFor(42), expected);
    } finally {
        process.umask(previousUmask);
    }
    const mode = statSync(expected).mode;
    assert.equal(mode & 0o777, 0o770);
    if (process.platform === "darwin" && !(mode & 0o2000)) {
        t.skip("setgid was not retained on the directory");
        return;
    }
    assert.equal(mode & 0o2770, 0o2770);
});

test("lock refuses a live process and takes over a stale pid", (t) => {
    const { dir, state } = setup(t);
    const path = join(dir, "state", "harness.pid");
    const other = createState(dir);
    state.acquireLock();
    assert.throws(() => other.acquireLock(), /already held/u);
    other.releaseLock();
    assert.equal(JSON.parse(readFileSync(path, "utf8")).pid, process.pid);
    state.releaseLock();
    assert.equal(existsSync(path), false);
    writeFileSync(path, "2147483647\n");
    other.acquireLock();
    assert.equal(JSON.parse(readFileSync(path, "utf8")).pid, process.pid);
    other.releaseLock();
    assert.equal(existsSync(path), false);
});

test("a lock from another boot is stale even when its pid is alive here", (t) => {
    const { dir } = setup(t);
    const path = join(dir, "state", "harness.pid");
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ pid: process.pid, boot: "boot-old" })}\n`);
    const state = createState(dir, { bootId: "boot-new" });
    state.acquireLock();
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { pid: process.pid, boot: "boot-new" });
    state.releaseLock();
    assert.equal(existsSync(path), false);
});

test("a lock from this boot with a live pid is refused, and so is an old-format lock with a live pid", (t) => {
    const { dir } = setup(t);
    const path = join(dir, "state", "harness.pid");
    mkdirSync(join(dir, "state"), { recursive: true });
    const state = createState(dir, { bootId: "boot-now" });
    writeFileSync(path, `${JSON.stringify({ pid: process.pid, boot: "boot-now" })}\n`);
    assert.throws(() => state.acquireLock(), /already held/u);
    writeFileSync(path, `${process.pid}\n`);
    assert.throws(() => state.acquireLock(), /already held/u);
    assert.equal(readFileSync(path, "utf8"), `${process.pid}\n`);
});

test("without a boot id on either side the pid alone decides the lock", (t) => {
    const { dir } = setup(t);
    const path = join(dir, "state", "harness.pid");
    mkdirSync(join(dir, "state"), { recursive: true });
    const state = createState(dir, { bootId: null });
    writeFileSync(path, `${JSON.stringify({ pid: process.pid, boot: "boot-old" })}\n`);
    assert.throws(() => state.acquireLock(), /already held/u);
    writeFileSync(path, `${JSON.stringify({ pid: 2147483647, boot: "boot-old" })}\n`);
    state.acquireLock();
    state.releaseLock();
    assert.equal(existsSync(path), false);
});

test("config has frozen defaults and strictly parses overrides without echoing invalid values", () => {
    const env = { BOARD_URL: "http://127.0.0.1:1///", HARNESS_TOKEN: "fixture-secret" };
    const defaults = readHarnessConfig(env);
    assert.equal(defaults.boardUrl, "http://127.0.0.1:1");
    assert.equal(defaults.integrationBranch, "agent/integration");
    assert.equal(defaults.baseBranch, "main");
    assert.throws(() => readHarnessConfig({ ...env, INTEGRATION_BRANCH: "main" }), /must start with agent\//u);
    assert.throws(() => readHarnessConfig({ ...env, INTEGRATION_BRANCH: "agent/bad name" }), /valid Git branch/u);
    assert.equal(defaults.dataDir, "/var/lib/nightshift");
    assert.ok(Object.isFrozen(defaults) && Object.isFrozen(defaults.intervals.retryDelaysMs));
    assert.deepEqual(defaults.intervals, {
        claimMs: 5_000, heartbeatMs: 60_000, leaseGraceMs: 240_000, idleLogMs: 600_000, healthMs: 3_600_000,
        retryDelaysMs: [5_000, 20_000, 60_000],
    });
    const config = readHarnessConfig({ ...env, TIRION_RUN_AS: "test", TIRION_TIMEOUT_S: "12", HARNESS_MAX_TOOL_CALLS: "0",
        HARNESS_RETRY_DELAYS_MS: "0, 2", HEALTH_INTERVAL_MS: "99" });
    assert.equal(config.tirion.runAs, "test");
    assert.equal(config.tirion.timeoutSeconds, 12);
    assert.equal(config.limits.maxToolCalls, 0);
    assert.deepEqual(config.intervals.retryDelaysMs, [0, 2]);
    assert.equal(config.intervals.healthMs, 99);
    assert.throws(() => readHarnessConfig({ ...env, HEALTH_INTERVAL_MS: "0" }), /HEALTH_INTERVAL_MS/u);
    for (const value of ["", "-1", "1.2", "1e3", "9007199254740992", "fixture-secret"]) {
        assert.throws(() => readHarnessConfig({ ...env, HARNESS_HEARTBEAT_MS: value }), { message: "HARNESS_HEARTBEAT_MS must be an integer >= 1" });
    }
    assert.throws(() => readHarnessConfig({}), /BOARD_URL is required/u);
    assert.throws(() => readHarnessConfig({ BOARD_URL: env.BOARD_URL, HARNESS_TOKEN: " " }), /HARNESS_TOKEN is required/u);
});

test("the alive time survives a restart, and a missing or damaged file has none", (t) => {
    const { dir, state } = setup(t);
    assert.equal(state.readAlive(), undefined);
    state.writeAlive("2026-12-22T16:09:28.000Z");
    assert.equal(createState(dir).readAlive(), "2026-12-22T16:09:28.000Z");
    for (const text of ["", "{\"at\":\"2026-12-22T16", "null", "{\"at\":5}", "{\"at\":\"soon\"}"]) {
        writeFileSync(join(dir, "state", "alive.json"), text);
        assert.equal(state.readAlive(), undefined, text);
    }
});
