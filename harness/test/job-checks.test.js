import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runWorkspaceChecks } from "../lib/job-checks.js";
import { COMMAND_LIMITS_MS } from "../lib/run-shell.js";

const STOP = "Stopped after 200 ms: the command did not finish.";
const SHORT_LIMITS = { ...COMMAND_LIMITS_MS, install: 200, test: 200 };

// A workspace with only the commands under test: no checks, no build, and nothing for the suite to start.
function fixture(t, app) {
    const dataDir = mkdtempSync(join(tmpdir(), "job-checks-"));
    t.after(() => rmSync(dataDir, { recursive: true, force: true }));
    const workspace = join(dataDir, "workspace");
    mkdirSync(workspace);
    const run = { card: 42, threadId: "thread-1", workspace, secrets: [], clean: (value) => value };
    return { run, config: { dataDir, app } };
}

test("a test command that runs past its limit is stopped, and the summary and the log both say so", async (t) => {
    const { run, config } = fixture(t, { testCmd: "echo partial output; exec sleep 300" });
    const summary = await runWorkspaceChecks(run, config, "validation", [], SHORT_LIMITS);
    assert.equal(summary.pass, false);
    assert.equal(summary.testsPass, false);
    assert.deepEqual(summary.tests, [{ name: "Test suite", message: `partial output\n${STOP}` }]);
    assert.equal(summary.failures, `Test suite: partial output\n${STOP}`);
    const log = readFileSync(join(config.dataDir, "state", "check-logs", "card-42", "thread-1", "validation.log"), "utf8");
    assert.ok(log.includes("partial output"));
    assert.ok(log.endsWith(`\n${STOP}\n`));
});

test("a long output keeps the stop line at the end of the summary message", async (t) => {
    const { run, config } = fixture(t, { testCmd: "head -c 5000 /dev/zero | tr '\\0' x; exec sleep 300" });
    const summary = await runWorkspaceChecks(run, config, "validation", [], SHORT_LIMITS);
    const [{ message }] = summary.tests;
    assert.ok(Buffer.byteLength(message) <= 2048);
    assert.ok(message.endsWith(`\n${STOP}`));
    assert.ok(summary.failures.endsWith(`\n${STOP}`));
});

test("a dependency install that runs past its limit fails the checks with the stop line, and no test runs", async (t) => {
    const { run, config } = fixture(t, { installCmd: "exec sleep 300", testCmd: "echo should-not-run" });
    const summary = await runWorkspaceChecks(run, config, "validation", [], SHORT_LIMITS);
    assert.equal(summary.pass, false);
    assert.equal(summary.testsPass, false);
    assert.deepEqual(summary.tests, [{ name: "Install", message: `Install failed\n${STOP}` }]);
    assert.ok(!readFileSync(join(config.dataDir, "state", "check-logs", "card-42", "thread-1", "validation.log"), "utf8").includes("should-not-run"));
});

test("a passing test command passes, and one that fails on its own gets no stop line", async (t) => {
    const passing = fixture(t, { testCmd: "echo all good" });
    const ok = await runWorkspaceChecks(passing.run, passing.config, "validation", [], SHORT_LIMITS);
    assert.deepEqual([ok.pass, ok.testsPass, ok.failures], [true, true, ""]);
    const failing = fixture(t, { testCmd: "echo broke; exit 3" });
    const failed = await runWorkspaceChecks(failing.run, failing.config, "validation", [], SHORT_LIMITS);
    assert.equal(failed.failures, "Test suite: broke");
    assert.ok(!failed.failures.includes("Stopped"));
});
