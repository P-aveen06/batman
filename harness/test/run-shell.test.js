import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { COMMAND_LIMITS_MS, CommandTimeoutError, limitText, runProcess, runShell, stoppedLine } from "../lib/run-shell.js";

function scratch(t) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-shell-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// A zombie has exited, so only a running process counts as alive.
function processRunning(pid) {
    try {
        process.kill(pid, 0);
    } catch (error) {
        if (error.code === "ESRCH") return false;
        throw error;
    }
    if (process.platform !== "linux") return true;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat[stat.lastIndexOf(")") + 2] !== "Z";
}

function killForCleanup(pid) {
    try {
        process.kill(pid, "SIGKILL");
    } catch (error) {
        if (error.code !== "ESRCH") throw error;
    }
}

test("a command that ignores SIGTERM is killed with its grandchild at the limit, and the call returns", async (t) => {
    const pidFile = join(scratch(t), "child.pid");
    const started = performance.now();
    const result = await runShell(`trap '' TERM; sleep 60 & echo $! > ${pidFile}; wait`, {
        cwd: tmpdir(), timeoutMs: 200, killAfterMs: 100,
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.signal, "SIGKILL");
    assert.ok(performance.now() - started < 5_000, "the call waited for more than the kill grace");
    assert.equal(processRunning(Number(readFileSync(pidFile, "utf8"))), false);
});

test("a command that exits and leaves a background child has that child killed", async (t) => {
    const pidFile = join(scratch(t), "child.pid");
    const result = await runShell(`sleep 60 & echo $! > ${pidFile}`, { cwd: tmpdir(), timeoutMs: 5_000 });
    assert.equal(result.code, 0);
    assert.equal(result.timedOut, false);
    assert.equal(processRunning(Number(readFileSync(pidFile, "utf8"))), false);
});

// A leader that starts a grandchild with `detached`: spawn returns only once the grandchild has its own session, so the
// group kill that ends the leader cannot reach it, and it keeps the leader's output open. The leader then prints "early".
function detachedGrandchild(pidFile, command) {
    const script = `const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const child = spawn("sh", ["-c", ${JSON.stringify(command)}], { detached: true, stdio: ["ignore", 1, 2] });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
child.unref();
console.log("early");`;
    return [process.execPath, ["-e", script]];
}

// The grandchild leads its own group, so the whole group is stopped.
function killGroupForCleanup(pgid) {
    try {
        process.kill(-pgid, "SIGKILL");
    } catch (error) {
        if (error.code !== "ESRCH") throw error;
    }
}

test("a grandchild that left the process group does not hold up the result, which is then incomplete", async (t) => {
    const pidFile = join(scratch(t), "child.pid");
    const started = performance.now();
    const [file, args] = detachedGrandchild(pidFile, "sleep 60");
    let output = "";
    const result = await runProcess(file, args, { cwd: tmpdir(), timeoutMs: 5_000, completeMs: 200, onStdout: (chunk) => { output += chunk; } });
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    t.after(() => killGroupForCleanup(grandchild));
    assert.equal(result.code, 0);
    assert.equal(result.incomplete, true);
    assert.equal(output, "early\n");
    assert.ok(performance.now() - started < 3_000, "the result waited for the grandchild's pipes");
});

test("a command that writes 5 MB and exits loses none of it", async () => {
    const size = 5 * 1024 * 1024;
    let received = 0;
    const result = await runProcess(process.execPath, ["-e", `process.stdout.write("x".repeat(${size}))`], {
        cwd: tmpdir(), timeoutMs: 30_000, onStdout: (chunk) => { received += Buffer.byteLength(chunk); },
    });
    assert.equal(result.code, 0);
    assert.equal(result.incomplete, false);
    assert.equal(received, size);
});

test("output that a grandchild writes after the leader exits is kept, when it arrives within the wait", async (t) => {
    const pidFile = join(scratch(t), "child.pid");
    const [file, args] = detachedGrandchild(pidFile, "sleep 0.3; echo late");
    let output = "";
    const result = await runProcess(file, args, { cwd: tmpdir(), timeoutMs: 10_000, onStdout: (chunk) => { output += chunk; } });
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    t.after(() => killGroupForCleanup(grandchild));
    assert.equal(result.code, 0);
    assert.equal(result.incomplete, false);
    assert.equal(output, "early\nlate\n");
});

test("a limit stops a command that exits on SIGTERM, and still reports the timeout", async () => {
    const result = await runShell("trap 'exit 0' TERM; sleep 60 & wait", { cwd: tmpdir(), timeoutMs: 200 });
    assert.equal(result.timedOut, true);
    assert.equal(result.code, 0);
});

test("output from both streams reaches onOutput, and an exit code is reported", async () => {
    let output = "";
    const result = await runShell("echo out; echo err >&2; exit 3", {
        cwd: tmpdir(), timeoutMs: 5_000, onOutput: (text) => { output += text; },
    });
    assert.equal(result.code, 3);
    assert.match(output, /^out\n/mu);
    assert.match(output, /^err\n/mu);
});

test("output beyond maxBuffer stops the command and is reported as an overflow", async () => {
    const script = "setInterval(() => process.stdout.write('x'.repeat(1000)), 10)";
    const result = await runProcess(process.execPath, ["-e", script], { cwd: tmpdir(), timeoutMs: 10_000, maxBuffer: 5_000 });
    assert.equal(result.overflow, true);
    assert.equal(result.timedOut, false);
    assert.equal(result.code, null);
});

test("a command that cannot start resolves with the error and no exit code", async (t) => {
    const result = await runShell("echo never", { cwd: join(scratch(t), "missing"), timeoutMs: 1_000 });
    assert.equal(result.code, null);
    assert.equal(result.error.code, "ENOENT");
});

test("a run without a positive whole-number limit is refused before anything starts", () => {
    assert.throws(() => runShell("true", {}), { name: "TypeError", message: "timeoutMs must be a positive integer" });
    assert.throws(() => runShell("true", { timeoutMs: 0 }), TypeError);
});

test("the limits are frozen, and the messages name the limit", () => {
    assert.deepEqual(COMMAND_LIMITS_MS, { git: 300_000, install: 600_000, test: 600_000, build: 600_000 });
    assert.ok(Object.isFrozen(COMMAND_LIMITS_MS));
    const error = new CommandTimeoutError("Git fetch", COMMAND_LIMITS_MS.git);
    assert.ok(error instanceof Error);
    assert.equal(error.name, "CommandTimeoutError");
    assert.equal(error.message, "Git fetch was stopped after 5 minutes");
    assert.equal(stoppedLine(COMMAND_LIMITS_MS.test), "Stopped after 10 minutes: the command did not finish.");
    assert.equal(stoppedLine(200), "Stopped after 200 ms: the command did not finish.");
    assert.equal(limitText(60_000), "1 minute");
});
