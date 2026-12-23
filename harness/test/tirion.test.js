import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { readBootId } from "../lib/boot-id.js";
import { createRunLog } from "../lib/run-log.js";
import { reapStaleTirion, runTirion, tirionArgv, UnstoppableProcessError } from "../lib/tirion.js";
import { assertProcessStopped } from "./fixtures/assert-process-stopped.js";

const fixture = new URL("./fixtures/fake-tirion.sh", import.meta.url);

function setEnv(t, name, value) {
    const old = process.env[name];
    t.after(() => {
        if (old === undefined) delete process.env[name];
        else process.env[name] = old;
    });
    process.env[name] = value;
}

function setup(t) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-tirion-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const workspace = join(dir, "workspace with spaces");
    mkdirSync(workspace);
    const bin = join(dir, "fake tirion");
    copyFileSync(fixture, bin);
    chmodSync(bin, 0o700);
    const config = {
        dataDir: dir, token: "fake-token-harness-42", githubToken: "fake-token-github-42", sonar: { token: "fake-token-sonar-42" },
        tirion: { bin, runAs: null, profile: "test-provider", model: "test-model", reasoning: "low", timeoutSeconds: 12 },
    };
    const logFile = join(dir, "run-log.jsonl");
    // Do not give the logger config secrets: the runner itself must sanitize its fields.
    const log = createRunLog({ file: logFile, sha: "fixture" });
    const step = "thread-1-step-2";
    const privateDir = join(workspace, ".nightshift");
    const resultFile = join(privateDir, `${step}.json`);
    const options = { workspace, briefText: "Implement fixture.\nNext line.\n\n", resultFile, alias: "thread-1", config, log };
    const readEvents = () => {
        const raw = readFileSync(logFile, "utf8");
        assert.doesNotMatch(raw, /fake-token|dummy-value/u);
        return raw.trim().split("\n").map((line) => JSON.parse(line));
    };
    setEnv(t, "FAKE_TIRION_MODE", "success");
    return { options, readEvents, privateDir, marker: join(privateDir, "tirion.pgid"), change: join(workspace, `fake-tirion-${step}.txt`) };
}

function assertSingleRun(readEvents) {
    const [event, ...rest] = readEvents();
    assert.deepEqual(rest, []);
    assert.equal(event.event, "tirion_run");
    assert.ok(Number.isFinite(event.duration_ms) && event.duration_ms >= 0);
    return event;
}

function killForCleanup(pgid) {
    try {
        process.kill(-pgid, "SIGKILL");
    } catch (error) {
        if (error.code !== "ESRCH") throw error;
    }
}

async function waitUntil(predicate) {
    const deadline = performance.now() + 3_000;
    while (!predicate()) {
        assert.ok(performance.now() < deadline, "Timed out waiting for fixture state");
        await sleep(20);
    }
}

// Whole lines only: a line that is still being written has no newline yet.
function tirionLines(file) {
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line));
}

function processRunning(pid) {
    try {
        process.kill(pid, 0);
        // A container's init may not reap its adopted (and already stopped) zombies.
        if (process.platform === "linux") {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
            return stat[stat.lastIndexOf(")") + 2] !== "Z";
        }
        return true;
    } catch (error) {
        if (error.code === "ESRCH" || error.code === "ENOENT") return false;
        throw error;
    }
}

test("runs Tirion with stdin, parses usage, and persists only redacted diagnostics", async (t) => {
    const { options, readEvents, privateDir, marker, change } = setup(t);
    const { resultFile, briefText } = options;
    setEnv(t, "FAKE_TIRION_EMIT_SECRETS", "1");
    setEnv(t, "FAKE_TIRION_EXPECT_BRIEF", briefText);
    for (const name of ["HARNESS_TOKEN", "SONAR_TOKEN", "GITHUB_TOKEN", "OPENCODE_API_KEY", "GH_TOKEN", "NIGHTSHIFT_GIT_TOKEN"]) {
        setEnv(t, name, "fake-token-env-42");
    }
    const previousUmask = process.umask(0o077);
    t.after(() => { process.umask(previousUmask); });
    const run = await runTirion(options);
    assert.equal(run.ok, true);
    assert.equal(run.exitClassification, "success");
    assert.equal(run.finalText, "Fake Tirion finished");
    assert.deepEqual(run.usage, {
        turn: { input_tokens: 14, output_tokens: 4, cached_input_tokens: 2, reasoning_output_tokens: 1 },
        session: { input_tokens: 30, output_tokens: 8 },
    });
    assert.equal(readFileSync(change, "utf8"), "built by thread-1\n");
    assert.equal(existsSync(marker), false);
    const mode = statSync(privateDir).mode;
    assert.equal(mode & 0o777, 0o770);
    await t.test("the shared Tirion state directory retains setgid", (permissions) => {
        if (process.platform === "darwin" && !(mode & 0o2000)) {
            permissions.skip("setgid was not retained on the directory");
            return;
        }
        assert.equal(mode & 0o2770, 0o2770);
    });
    const stdout = readFileSync(`${resultFile}.stdout.log`, "utf8");
    const stderr = readFileSync(`${resultFile}.stderr.log`, "utf8");
    assert.match(stdout, /env=unset,unset,unset,unset,unset,unset/u);
    assert.match(stdout, /stdout \[redacted\] \[redacted\]/u);
    assert.match(stderr, /stderr \[redacted\] \[redacted\] \[redacted\]/u);
    assert.doesNotMatch(stdout + stderr, /fake-token|dummy-value/u);
    assert.equal(statSync(`${resultFile}.stdout.log`).mode & 0o777, 0o600);
    assert.equal(statSync(`${resultFile}.stderr.log`).mode & 0o777, 0o600);
    const event = assertSingleRun(readEvents);
    assert.equal(run.seconds, event.duration_ms / 1_000);
    assert.deepEqual(event.tokens, { in: 30, out: 8 });
    assert.deepEqual(event.details, {
        exit_code: 0, signal: null, exit_classification: "success", outcome_status: "completed", aborted: false, provider_requests: 2,
    });
});

test("tirion.jsonl records start, each parsed stdout event and finish in order, with secrets scrubbed", async (t) => {
    const { options } = setup(t);
    setEnv(t, "FAKE_TIRION_EMIT_SECRETS", "1");
    const run = await runTirion({ ...options, card: 42, job: "build", attempt: 2, step: "03-run-tirion" });
    assert.equal(run.ok, true);
    const file = join(options.config.dataDir, "state", "logs", "tirion.jsonl");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const raw = readFileSync(file, "utf8");
    assert.doesNotMatch(raw, /fake-token|dummy-value/u);
    const lines = raw.trim().split("\n").map((line) => JSON.parse(line));
    // Six stdout lines are JSON objects (the plain line and the array are counted as unparsed).
    assert.deepEqual(lines.map(({ event }) => event), [
        "tirion_started", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_finished",
    ]);
    for (const line of lines) {
        assert.ok(Number.isFinite(Date.parse(line.ts)));
        assert.equal(line.card, 42);
        assert.equal(line.job, "build");
        assert.equal(line.attempt, 2);
        assert.equal(line.step, "03-run-tirion");
        assert.equal(line.session_alias, "thread-1");
    }
    const [started, header, , secretEvent, envEvent, , , finished] = lines;
    assert.deepEqual([started.model, started.reasoning], ["test-model", "low"]);
    assert.equal(header.data.type, "stream_header");
    assert.equal(secretEvent.data.message, "stdout [redacted] [redacted]");
    assert.equal(envEvent.data.message, "env=unset,unset,unset,unset,unset,unset");
    assert.equal(finished.exit_code, 0);
    assert.equal(finished.exit_classification, "success");
    assert.equal(finished.final_text, "Fake Tirion finished");
    assert.deepEqual(finished.tokens, { in: 30, out: 8 });
    assert.equal(finished.unparsed_lines, 2);
    assert.ok(Number.isFinite(finished.duration_ms));
});

test("tirion.jsonl still finishes a failed run and a log write failure never fails the run", async (t) => {
    const { options } = setup(t);
    setEnv(t, "FAKE_TIRION_MODE", "fail");
    const run = await runTirion({ ...options, card: 7, job: "build", attempt: 1, step: "03-run-tirion" });
    assert.equal(run.ok, false);
    const file = join(options.config.dataDir, "state", "logs", "tirion.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual([lines[0].event, lines.at(-1).event], ["tirion_started", "tirion_finished"]);
    assert.equal(lines.at(-1).exit_code, 1);
    assert.equal(lines.at(-1).exit_classification, "incomplete");

    // A file where the logs directory must go makes every tirion.jsonl write fail; the run must still complete.
    const stateDir = join(options.config.dataDir, "state");
    rmSync(stateDir, { recursive: true, force: true });
    writeFileSync(stateDir, "not a directory");
    const again = await runTirion({ ...options, card: 7, job: "build", attempt: 1, step: "03-run-tirion" });
    assert.equal(again.ok, false);
    assert.equal(again.exitClassification, "incomplete");
});

test("sets the Tirion npm cache and keeps credentials out of its environment", async (t) => {
    const { options } = setup(t);
    const secrets = ["OPENCODE_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "SONAR_TOKEN", "HARNESS_TOKEN", "MY_EXTRA_SECRET"];
    const valueFor = (name) => `fixture-${name.toLowerCase()}-value`;
    for (const name of secrets) setEnv(t, name, valueFor(name));
    setEnv(t, "FAKE_TIRION_RESULT_FILE", options.resultFile);
    writeFileSync(options.config.tirion.bin, `#!/bin/sh
set -eu
umask 077
env > "$FAKE_TIRION_RESULT_FILE.env"
printf '%s\\n' '{"exit_classification":"success"}' > "$FAKE_TIRION_RESULT_FILE"
`);

    assert.equal((await runTirion(options)).ok, true);
    const childEnv = readFileSync(`${options.resultFile}.env`, "utf8");
    assert.match(childEnv, /^FAKE_TIRION_MODE=success$/mu);
    const cache = join(options.config.dataDir, "npm-cache");
    assert.ok(childEnv.split("\n").includes(`npm_config_cache=${cache}`));
    assert.ok(childEnv.split("\n").includes(`npm_config_logs_dir=${join(cache, "_logs")}`));
    for (const name of secrets) {
        assert.ok(!childEnv.includes(name), `Tirion received the name ${name}`);
        assert.ok(!childEnv.includes(valueFor(name)), `Tirion received the value of ${name}`);
    }
});

for (const [mode, code, classification] of [
    ["fail", 1, "incomplete"], ["incomplete-zero", 0, "incomplete"], ["success-nonzero", 7, "success"],
    ["invalid", 0, null], ["missing", 0, null],
]) {
    test(`reports failure for ${mode} and never reuses an old result`, async (t) => {
        const { options, readEvents, privateDir, marker, change } = setup(t);
        process.env.FAKE_TIRION_MODE = mode;
        mkdirSync(privateDir, { mode: 0o700 });
        writeFileSync(options.resultFile, '{"exit_classification":"success"}');
        const run = await runTirion(options);
        assert.equal(run.ok, false);
        assert.equal(run.exitClassification, classification);
        assert.equal(existsSync(marker), false);
        assert.equal(existsSync(change), false);
        const { details } = assertSingleRun(readEvents);
        assert.equal(details.exit_code, code);
        assert.equal(details.exit_classification, classification);
        if (classification === null) assert.equal(details.reason, "missing_or_invalid_result");
    });
}

test("redacts refused arguments and handles an executable that cannot be spawned", async (t) => {
    const { options, readEvents, marker } = setup(t);
    const bin = options.config.tirion.bin;
    options.config.tirion.bin = `${bin}-${options.config.token}`;
    assert.equal((await runTirion(options)).ok, false);
    options.config.tirion.bin = `${bin}-missing`;
    assert.equal((await runTirion(options)).ok, false);
    const events = readEvents();
    assert.deepEqual(events.map(({ event }) => event), ["tirion_run", "tirion_run"]);
    assert.deepEqual(events.map(({ details }) => details.reason), ["Credentials are not permitted in Tirion arguments", "spawn_failed"]);
    assert.equal(existsSync(marker), false);
});

test("builds sudo argv without invoking sudo and rejects unsafe aliases", async (t) => {
    const { options, readEvents, marker } = setup(t);
    const { config, workspace, resultFile } = options;
    config.tirion.runAs = "other-user";
    assert.deepEqual(tirionArgv(options), {
        command: "sudo",
        args: [
            "-n", "-u", "other-user", "-H", config.tirion.bin, "-C", workspace, "--mode", "build", "--access", "workspace",
            "--build-provider-profile", "test-provider", "--build-base-model", "test-model", "--reasoning-effort", "low",
            "--prompt-permission-mode", "fail-on-ask", "--session-id", "thread-1", "--format", "jsonl",
            "--result-file", resultFile, "--timeout", "12", "-q", "-p", "-",
        ],
    });
    for (const alias of ["", "--option with space", "session\n", "./session", `semi;${config.token}`]) {
        assert.throws(() => tirionArgv({ ...options, alias }), { message: "Invalid Tirion session alias" });
    }
    const run = await runTirion({ ...options, signal: AbortSignal.abort(new Error(config.token)) });
    assert.equal(run.ok, false);
    assert.equal(existsSync(marker), false);
    const { details } = assertSingleRun(readEvents);
    assert.equal(details.aborted, true);
    assert.equal(details.reason, "aborted_before_spawn");
});

test("reaps a stale detached process group and never signals the harness group", async (t) => {
    const { options, readEvents, marker, privateDir } = setup(t);
    mkdirSync(privateDir, { mode: 0o700 });
    const child = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
    t.after(() => { if (child.exitCode === null && child.signalCode === null && child.pid) killForCleanup(child.pid); });
    const exited = once(child, "exit");
    const ownGroupPids = process.platform === "darwin"
        ? execFileSync("/usr/bin/pgrep", ["-a", "-g", "0"], { encoding: "utf8" }).trim().split(/\s+/u)
        : [execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim()];
    for (const invalid of ["-1", "0", "1", "9007199254740993", "123;true", String(process.pid), ...ownGroupPids]) {
        writeFileSync(marker, `${invalid}\n`, { mode: 0o600 });
        assert.equal(reapStaleTirion(options.workspace, options.log), false);
        assert.equal(existsSync(marker), false);
    }
    writeFileSync(marker, `${child.pid}\n`, { mode: 0o600 });
    assert.equal((await runTirion(options)).ok, true);
    assert.deepEqual(await exited, [null, "SIGKILL"]);
    const events = readEvents();
    assert.deepEqual(events.map(({ event }) => event), ["recovery", "tirion_run"]);
    assert.deepEqual(events[0].details, { reason: "stale_tirion", pgid: child.pid });
    assert.equal(existsSync(marker), false);
});

test("lease abort escalates to KILL even when the leader exits and the child closes stdio", { timeout: 20_000 }, async (t) => {
    const { options, readEvents, marker } = setup(t);
    process.env.FAKE_TIRION_MODE = "sleep";
    const controller = new AbortController();
    const run = runTirion({ ...options, signal: controller.signal });
    const readyFile = `${options.resultFile}.ready`;
    const childFile = `${options.resultFile}.child`;
    let pgid;
    try {
        await waitUntil(() => existsSync(readyFile) && existsSync(childFile));
        // The marker is `<pgid> <boot id>`.
        pgid = Number(readFileSync(marker, "utf8").split(" ")[0]);
        const descendant = Number(readFileSync(childFile, "utf8"));
        assert.ok(pgid > 1 && descendant > 1 && pgid !== descendant);
        assert.equal(statSync(marker).mode & 0o777, 0o600);
        const abortedAt = performance.now();
        controller.abort(new Error(options.config.token));
        await assertProcessStopped(pgid);
        assert.equal(processRunning(descendant), true);
        assert.equal(existsSync(marker), true);
        assert.equal((await run).ok, false);
        assert.ok(performance.now() - abortedAt >= 9_900, "TERM grace elapsed before group was killed");
        await waitUntil(() => !processRunning(descendant));
        assert.equal(existsSync(marker), false);
        const { details } = assertSingleRun(readEvents);
        assert.equal(details.aborted, true);
        assert.equal(details.reason, "aborted");
        assert.equal(details.exit_code, 143);
    } finally {
        controller.abort();
        if (pgid && existsSync(marker)) killForCleanup(pgid);
        await run;
    }
});

const markerLine = (pgid, boot) => (boot ? `${pgid} ${boot}\n` : `${pgid}\n`);
const markerReady = (marker) => existsSync(marker) && readFileSync(marker, "utf8").endsWith("\n");
const pgidOf = (marker) => Number(readFileSync(marker, "utf8").split(" ")[0]);

// Makes the kernel refuse signals to one group, as it does for a process that another user runs under sudo.
function denyGroup(t, pgid) {
    const real = process.kill;
    return t.mock.method(process, "kill", (pid, signal) => {
        if (pid === -pgid) throw Object.assign(new Error("Operation not permitted"), { code: "EPERM" });
        return real.call(process, pid, signal);
    });
}

test("an EPERM stop ends normally when the child closes by itself within the grace time", async (t) => {
    const { options, readEvents, marker } = setup(t);
    process.env.FAKE_TIRION_MODE = "linger";
    const controller = new AbortController();
    const run = runTirion({ ...options, signal: controller.signal, graceMs: 5_000 });
    await waitUntil(() => markerReady(marker));
    denyGroup(t, pgidOf(marker));
    controller.abort();
    const outcome = await run;
    assert.equal(outcome.ok, false);
    assert.equal(outcome.exitClassification, null);
    assert.equal(existsSync(marker), false);
    const { details } = assertSingleRun(readEvents);
    assert.equal(details.reason, "aborted");
});

test("a child that cannot be stopped and does not close makes the run reject, and its marker stays", async (t) => {
    const { options, marker } = setup(t);
    process.env.FAKE_TIRION_MODE = "sleep";
    const controller = new AbortController();
    const outcome = runTirion({ ...options, signal: controller.signal, graceMs: 200 }).then(() => null, (error) => error);
    let pgid;
    let kill;
    try {
        await waitUntil(() => markerReady(marker));
        pgid = pgidOf(marker);
        const boot = readBootId();
        kill = denyGroup(t, pgid);
        controller.abort();
        const error = await outcome;
        assert.ok(error instanceof UnstoppableProcessError);
        assert.equal(error.name, "UnstoppableProcessError");
        assert.equal(error.message, "Tirion could not be stopped; the harness restarts to clear it");
        assert.equal(readFileSync(marker, "utf8"), markerLine(pgid, boot));
        assert.equal(processRunning(pgid), true);
    } finally {
        controller.abort();
        kill?.mock.restore();
        if (pgid) killForCleanup(pgid);
    }
});

test("a live group of this boot that cannot be signalled is UnstoppableProcessError, and its marker stays", async (t) => {
    const { options, marker, privateDir } = setup(t);
    mkdirSync(privateDir, { mode: 0o700 });
    const child = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
    const kill = denyGroup(t, child.pid);
    // Restore the real kill before cleanup: the mock would refuse the cleanup signal too.
    t.after(() => {
        kill.mock.restore();
        killForCleanup(child.pid);
    });
    writeFileSync(marker, markerLine(child.pid, readBootId()), { mode: 0o600 });
    assert.throws(() => reapStaleTirion(options.workspace, options.log), UnstoppableProcessError);
    assert.equal(existsSync(marker), true);
    assert.equal(processRunning(child.pid), true);
});

test("a marker of this boot reaps its group, and a marker with extra fields is dropped without a signal", async (t) => {
    const { options, readEvents, marker, privateDir } = setup(t);
    mkdirSync(privateDir, { mode: 0o700 });
    const child = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
    const exited = once(child, "exit");
    t.after(() => { if (child.exitCode === null && child.signalCode === null) killForCleanup(child.pid); });
    writeFileSync(marker, markerLine(child.pid, readBootId()), { mode: 0o600 });
    assert.equal(reapStaleTirion(options.workspace, options.log), true);
    assert.deepEqual(await exited, [null, "SIGKILL"]);
    assert.equal(existsSync(marker), false);
    assert.deepEqual(readEvents()[0].details, { reason: "stale_tirion", pgid: child.pid });

    const kill = t.mock.method(process, "kill");
    writeFileSync(marker, `${child.pid} ${readBootId()} extra\n`, { mode: 0o600 });
    assert.equal(reapStaleTirion(options.workspace, options.log), false);
    assert.equal(existsSync(marker), false);
    assert.equal(kill.mock.calls.some(({ arguments: [pid] }) => pid === -child.pid), false);
});

test("a marker from another boot is removed without signalling the group it names", async (t) => {
    const boot = readBootId();
    if (!boot) {
        t.skip("This system has no boot id");
        return;
    }
    const { options, marker, privateDir } = setup(t);
    mkdirSync(privateDir, { mode: 0o700 });
    const child = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) killForCleanup(child.pid); });
    writeFileSync(marker, `${child.pid} ${boot}-earlier\n`, { mode: 0o600 });
    const kill = t.mock.method(process, "kill");
    assert.equal(reapStaleTirion(options.workspace, options.log), false);
    assert.equal(existsSync(marker), false);
    assert.equal(kill.mock.calls.some(({ arguments: [pid] }) => pid === -child.pid), false);
    assert.equal(processRunning(child.pid), true);
});

test("runTirion returns its session, model and times, and counts the completed tool calls by kind", async (t) => {
    const { options, readEvents } = setup(t);
    setEnv(t, "FAKE_TIRION_TOOLS", "read_slice grep shell apply_patch mystery");
    const run = await runTirion(options);
    assert.equal(run.ok, true);
    assert.equal(run.sessionId, "thread-1");
    assert.equal(run.model, "test-model");
    assert.deepEqual(run.actions, { read: 2, command: 1, edit: 1, other: 1 });
    assert.match(run.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u);
    assert.ok(run.endedAt >= run.startedAt);
    assertSingleRun(readEvents);
});

test("a run with no completed tool calls counts zero, and a run over the stdout limit still counts its tool calls", async (t) => {
    const { options } = setup(t);
    assert.deepEqual((await runTirion(options)).actions, { read: 0, command: 0, edit: 0, other: 0 });
    setEnv(t, "FAKE_TIRION_MODE", "big-output");
    setEnv(t, "FAKE_TIRION_TOOLS", "read_slice shell");
    const big = await runTirion(options);
    assert.equal(big.ok, true);
    assert.deepEqual(big.actions, { read: 1, command: 1, edit: 0, other: 0 });
});

test("a run that writes no stdout has no counts, since they are unknown rather than zero", async (t) => {
    const { options } = setup(t);
    writeFileSync(options.config.tirion.bin, "#!/bin/sh\nexit 0\n");
    assert.equal((await runTirion(options)).actions, null);
});

test("a run that Tirion ends by its own timeout reports the timed_out classification", async (t) => {
    const { options } = setup(t);
    setEnv(t, "FAKE_TIRION_MODE", "timed-out");
    const run = await runTirion(options);
    assert.equal(run.ok, false);
    assert.equal(run.exitClassification, "timed_out");
});

test("tirion.jsonl holds each event while Tirion is still running", async (t) => {
    const { options } = setup(t);
    setEnv(t, "FAKE_TIRION_MODE", "hold");
    const file = join(options.config.dataDir, "state", "logs", "tirion.jsonl");
    const release = `${options.resultFile}.release`;
    let ended = false;
    const run = runTirion({ ...options, card: 3 }).finally(() => { ended = true; });
    let outcome;
    try {
        await waitUntil(() => tirionLines(file).some(({ data }) => data?.message === "fake Tirion started"));
        assert.equal(ended, false);
        assert.equal(tirionLines(file).some(({ event }) => event === "tirion_finished"), false);
    } finally {
        writeFileSync(release, "");
        outcome = await run;
    }
    assert.equal(outcome.ok, true);
    assert.deepEqual(tirionLines(file).map(({ event }) => event), [
        "tirion_started", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_finished",
    ]);
});

test("an aborted run keeps the events it already received in tirion.jsonl, and still writes its finish", async (t) => {
    const { options } = setup(t);
    setEnv(t, "FAKE_TIRION_MODE", "hold");
    const file = join(options.config.dataDir, "state", "logs", "tirion.jsonl");
    const controller = new AbortController();
    const run = runTirion({ ...options, card: 4, signal: controller.signal });
    // The env event is the last one the fake Tirion writes before it holds.
    await waitUntil(() => tirionLines(file).some(({ data }) => data?.message?.startsWith("env=")));
    controller.abort();
    assert.equal((await run).ok, false);
    const lines = tirionLines(file);
    assert.deepEqual(lines.map(({ event }) => event), ["tirion_started", "tirion_event", "tirion_event", "tirion_event", "tirion_finished"]);
    assert.equal(lines.at(-1).exit_code, null);
});

test("a stdout above 8 MiB keeps its events in tirion.jsonl, and only its over-long line is lost", async (t) => {
    const { options } = setup(t);
    setEnv(t, "FAKE_TIRION_MODE", "big-output");
    const run = await runTirion({ ...options, card: 5 });
    assert.equal(run.ok, true);
    const lines = tirionLines(join(options.config.dataDir, "state", "logs", "tirion.jsonl"));
    assert.deepEqual(lines.map(({ event }) => event), [
        "tirion_started", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_event", "tirion_finished",
    ]);
    // The over-long line, the plain line and the array are the three stdout lines that are not JSON objects.
    assert.equal(lines.at(-1).unparsed_lines, 3);
});

test("every tirion.jsonl line carries the card's project, and a card without one has no project key", async (t) => {
    const { options } = setup(t);
    const file = join(options.config.dataDir, "state", "logs", "tirion.jsonl");
    await runTirion({ ...options, card: 42, project: "alpha" });
    await runTirion({ ...options, card: 43 });
    const lines = tirionLines(file);
    const withProject = lines.filter(({ card }) => card === 42);
    const withoutProject = lines.filter(({ card }) => card === 43);
    assert.ok(withProject.length > 0 && withoutProject.length > 0);
    assert.ok(withProject.every(({ project }) => project === "alpha"));
    assert.ok(withoutProject.every((line) => !Object.hasOwn(line, "project")));
});
