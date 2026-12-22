import assert from "node:assert/strict";
import test from "node:test";
import { createCiWatch, keepTail, logExcerpt, tellingLine } from "../lib/ci-status.js";
import { GitHubError } from "../lib/github.js";

const pr = 17;
const sha = "a".repeat(40);
const older = "b".repeat(40);
const coverage = "ERROR: Coverage for lines (76.12%) does not meet global threshold (80%)";
const coverageLog = [
    "2026-12-22T06:52:49.0000000Z ##[group]Run npm test",
    `2026-12-22T06:52:51.0000000Z \u001b[31m${coverage}\u001b[39m`,
    "2026-12-22T06:52:51.5000000Z ##[error]Process completed with exit code 1.",
    "2026-12-22T06:52:52.0000000Z Post job cleanup.",
].join("\n");

function recorder() {
    const entries = [];
    return { entries, info() {}, error() {}, warn(event, entry) { entries.push({ event, ...entry }); } };
}

function replies(...values) {
    return async ({ signal } = {}) => {
        signal?.throwIfAborted();
        const value = values.shift();
        if (value instanceof Error) throw value;
        return value;
    };
}

function fakeGitHub(methods = {}) {
    return { getPull: async () => undefined, listRunsForSha: async () => [], listJobs: async () => [], jobLog: async () => "", ...methods };
}

const pull = (mergeable, head = sha) => ({ mergeable, head: { sha: head } });
const run = (overrides = {}) => ({ id: 9, head_sha: sha, event: "pull_request", status: "completed", conclusion: "failure", ...overrides });
const job = (steps, overrides = {}) => ({ id: 77, name: "test", conclusion: "failure", steps: steps.map(([name, conclusion]) => ({ name, conclusion })), ...overrides });
const failingAt = (name) => job([["Set up job", "success"], [name, "failure"]]);

test("a conflict needs two polls that both report mergeable false on our head", async () => {
    const check = createCiWatch({ github: fakeGitHub({ getPull: replies(pull(false), pull(false)) }), pr, sha, log: recorder() });
    assert.equal(await check(), undefined);
    assert.deepEqual(await check(), { status: "conflict" });
});

test("null mergeable neither confirms nor resets a conflict, while an older head or a clean merge resets it", async () => {
    const watch = (...pulls) => createCiWatch({ github: fakeGitHub({ getPull: replies(...pulls) }), pr, sha, log: recorder() });
    const nullBetween = watch(pull(false), pull(null), pull(false));
    assert.deepEqual([await nullBetween(), await nullBetween(), await nullBetween()], [undefined, undefined, { status: "conflict" }]);
    const olderHead = watch(pull(false), pull(false, older), pull(false));
    assert.deepEqual([await olderHead(), await olderHead(), await olderHead()], [undefined, undefined, undefined]);
    const clean = watch(pull(false), pull(true), pull(false));
    assert.deepEqual([await clean(), await clean(), await clean()], [undefined, undefined, undefined]);
    const unknown = watch(pull(null), pull(null));
    assert.deepEqual([await unknown(), await unknown()], [undefined, undefined]);
});

test("only the newest run for our head SHA on the pull_request event decides, and only a completed failure counts", async () => {
    const check = (runs) => createCiWatch({ github: fakeGitHub({ listRunsForSha: async () => runs, listJobs: async () => [failingAt("Run tests")] }), pr, sha, log: recorder() })();
    assert.equal(await check([run({ head_sha: older })]), undefined);
    assert.equal(await check([run({ event: "push" })]), undefined);
    assert.equal(await check([run({ id: 8, conclusion: "success" }), run({ id: 9, head_sha: older })]), undefined);
    assert.equal(await check([run({ id: 8, conclusion: "failure" }), run({ id: 9, conclusion: "success" })]), undefined);
    assert.equal(await check([run({ conclusion: "cancelled" })]), undefined);
    assert.equal(await check([run({ conclusion: "timed_out" })]), undefined);
    assert.equal(await check([run({ status: "in_progress", conclusion: null })]), undefined);
});

test("a failed Sonar step is not an answer at once, and setup or checkout failures are infrastructure", async () => {
    const check = (...jobs) => createCiWatch({ github: fakeGitHub({ listRunsForSha: async () => [run()], listJobs: async () => jobs }), pr, sha, log: recorder() })();
    assert.equal(await check(failingAt("Run SonarQube scan")), undefined);
    assert.deepEqual(await check(failingAt("Set up job")), { status: "ci_failed", step: "Set up job", infra: true });
    assert.deepEqual(await check(failingAt("Checkout code")), { status: "ci_failed", step: "Checkout code", infra: true });
    assert.deepEqual(await check(job([["Set up job", "success"]])), { status: "ci_failed", step: "test", infra: true });
});

const refusedLog = [
    "2026-12-22T18:00:01.0000000Z   SONAR_TOKEN: ***",
    "2026-12-22T18:00:09.0000000Z ERROR Failed to query server version: GET https://sonarqube.us/api/server/version failed with HTTP 401. Please check the property sonar.token or the environment variable SONAR_TOKEN.",
    "2026-12-22T18:00:10.0000000Z ##[error]Process completed with exit code 3.",
].join("\n");

function sonarWatch(jobLog, runs = () => [run({ run_attempt: 1 })]) {
    let now = 0;
    const check = createCiWatch({ github: fakeGitHub({
        listRunsForSha: async () => runs(), listJobs: async () => [failingAt("Run SonarQube scan")], jobLog: async () => jobLog(),
    }), pr, sha, log: recorder(), clock: () => now, sonarGraceMs: 100 });
    return (at) => { now = at; return check(); };
}

test("a Sonar step that stays failed without an analysis stops the wait, and says whether Sonar refused the token", async () => {
    const refused = sonarWatch(() => refusedLog);
    assert.deepEqual([await refused(0), await refused(99)], [undefined, undefined]);
    const { log, ...result } = await refused(100);
    assert.deepEqual(result, { status: "sonar_failed", step: "Run SonarQube scan", refused: true });
    assert.match(tellingLine(log), /^ERROR Failed to query server version/u);

    const other = sonarWatch(() => "SONAR_TOKEN: ***\nERROR Unable to download the scanner: connection reset\n##[error]failed");
    await other(0);
    assert.equal((await other(100)).refused, false);
});

test("a Sonar step that sent its report keeps the wait open, as a red gate or a slow one does", async () => {
    for (const line of ["ANALYSIS SUCCESSFUL, you can find the results at: https://sonarqube.us/x", "More about the report processing at https://sonarqube.us/api/ce/task?id=1"]) {
        const sent = sonarWatch(() => `${line}\nQUALITY GATE STATUS: FAILED\n##[error]failed`);
        await sent(0);
        assert.equal(await sent(1_000), undefined);
    }
});

test("a rerun of the failed Sonar step starts the time again, and an unreadable log gets three times as long", async () => {
    let attempt = 1;
    const rerun = sonarWatch(() => refusedLog, () => [run({ run_attempt: attempt })]);
    await rerun(0);
    attempt = 2;
    assert.deepEqual([await rerun(100), (await rerun(200)).status], [undefined, "sonar_failed"]);

    const unreadable = sonarWatch(() => { throw new GitHubError(500, "Server error"); });
    await unreadable(0);
    assert.deepEqual([await unreadable(299), await unreadable(300)], [undefined, { status: "sonar_failed", step: "Run SonarQube scan", refused: false, log: "" }]);
});

test("a failed test step reads the job log and reports red with its excerpt", async () => {
    const requested = [];
    const check = createCiWatch({ github: fakeGitHub({
        listRunsForSha: async () => [run()],
        listJobs: async () => [failingAt("Run tests")],
        jobLog: async ({ jobId }) => {
            requested.push(jobId);
            return coverageLog;
        },
    }), pr, sha, log: recorder() });
    const result = await check();
    assert.deepEqual(requested, [77]);
    assert.deepEqual(result, {
        status: "ci_failed", step: "Run tests", infra: false,
        log: `##[group]Run npm test\n${coverage}\n##[error]Process completed with exit code 1.`,
    });
    assert.equal(tellingLine(result.log), coverage);
});

test("GitHub 5xx, 403 and garbage replies keep polling and record a recovery warning", async () => {
    const log = recorder();
    const failing = createCiWatch({ github: fakeGitHub({
        getPull: async () => { throw new GitHubError(500, "Server error"); },
        listRunsForSha: async () => { throw new GitHubError(403, "Forbidden"); },
    }), pr, sha, log });
    assert.equal(await failing(), undefined);
    const garbage = createCiWatch({ github: fakeGitHub({ listRunsForSha: async () => ({ workflow_runs: "garbage" }) }), pr, sha, log });
    assert.equal(await garbage(), undefined);
    assert.deepEqual(log.entries.map(({ event, details }) => [event, details.reason, details.status]), [
        ["recovery", "ci_poll_retry", 500], ["recovery", "ci_poll_retry", 403], ["recovery", "ci_poll_retry", undefined],
    ]);
});

test("an unreadable log still reports the step as red, with no excerpt", async () => {
    const log = recorder();
    const check = createCiWatch({ github: fakeGitHub({
        listRunsForSha: async () => [run()],
        listJobs: async () => [failingAt("Run tests")],
        jobLog: async () => { throw new GitHubError(404, "Not Found"); },
    }), pr, sha, log });
    assert.deepEqual(await check(), { status: "ci_failed", step: "Run tests", infra: false, log: "" });
    assert.deepEqual(log.entries.map(({ event, details }) => [event, details.reason, details.status]), [["recovery", "ci_log_unavailable", 404]]);
});

test("an aborted check rethrows the abort and records no retry", async () => {
    const controller = new AbortController();
    const log = recorder();
    const check = createCiWatch({ github: fakeGitHub({
        getPull: async () => {
            controller.abort("hold");
            throw new GitHubError(undefined, "Request failed");
        },
    }), pr, sha, log });
    await assert.rejects(check(controller.signal), (error) => error === "hold");
    assert.deepEqual(log.entries, []);
});

test("logExcerpt strips stamps and ANSI, keeps 60 lines ending at the last error line, and tellingLine skips the exit line", () => {
    const lines = Array.from({ length: 100 }, (_, index) => `2026-12-22T06:52:50.0000000Z line ${index}`);
    lines.push("2026-12-22T06:52:51.0000000Z \u001b[31m##[error]boom\u001b[0m", "2026-12-22T06:52:52.0000000Z after");
    const excerpt = logExcerpt(lines.join("\n")).split("\n");
    assert.equal(excerpt.length, 60);
    assert.deepEqual([excerpt[0], excerpt.at(-1)], ["line 41", "##[error]boom"]);
    assert.equal(logExcerpt("2026-12-22T06:52:50.0000000Z no marker"), "");
    assert.equal(tellingLine("ERROR: Coverage 76%\n##[error]Process completed with exit code 1."), "ERROR: Coverage 76%");
    assert.equal(tellingLine("npm output\n##[error]Process completed with exit code 1."), undefined);
});

test("tellingLine keeps the coverage threshold line ahead of npm's trailer", () => {
    const excerpt = [
        "ERROR: Coverage for lines (76.19%) does not meet global threshold (80%)",
        "npm error Lifecycle script `test:coverage` failed with error:",
        "npm error code 1",
        "npm error command failed",
        "npm error command sh -c vitest run --coverage",
        "##[error]Process completed with exit code 1.",
    ].join("\n");
    assert.equal(tellingLine(excerpt), "ERROR: Coverage for lines (76.19%) does not meet global threshold (80%)");
});

test("tellingLine names the first specific npm error when npm ci fails, not its code, path or log lines", () => {
    const excerpt = [
        "npm error code EUSAGE",
        "npm error",
        "npm error `npm ci` can only install packages when the lock file is out of sync.",
        "npm error Missing: vitest@3.2.4 from lock file",
        "npm error A complete log of this run can be found in: /home/runner/.npm/_logs/debug.log",
        "##[error]Process completed with exit code 1.",
    ].join("\n");
    assert.equal(tellingLine(excerpt), "npm error `npm ci` can only install packages when the lock file is out of sync.");
});

test("tellingLine uses npm's generic lines or warnings only when nothing more specific exists", () => {
    assert.equal(tellingLine("npm error code 1\nnpm error command failed\nnpm error command sh -c vitest run\n##[error]Process completed with exit code 1."), undefined);
    assert.equal(tellingLine("npm warn deprecated inflight@1.0.6: not supported\nnpm error code 1"), "npm warn deprecated inflight@1.0.6: not supported");
    assert.equal(tellingLine("npm ERR! Lifecycle script `build` failed with error:\nnpm ERR! code 1"), "npm ERR! Lifecycle script `build` failed with error:");
});

test("keepTail drops the oldest whole lines until the text fits", () => {
    assert.equal(keepTail("aaa\nbb\ncc\ndd", 6), "cc\ndd");
    assert.equal(keepTail(`head\n${"x".repeat(9)}\nend`, 14), `${"x".repeat(9)}\nend`);
    assert.equal(keepTail("", 4), "");
});

test("keepTail stays within the limit and on valid UTF-8, even when a cut would fall inside a character", () => {
    const dash = "\u2014";
    assert.equal(keepTail(`x\n${dash.repeat(2)}`, 8), `x\n${dash.repeat(2)}`);
    assert.equal(keepTail(`x\n${dash.repeat(2)}`, 7), dash.repeat(2));
    assert.equal(keepTail(`head\n${dash.repeat(2000)}`, 3072), dash.repeat(1024));
    assert.equal(keepTail(`head\n${dash.repeat(2000)}`, 3071), dash.repeat(1023));
    for (let max = 1; max <= 40; max += 1) {
        const clipped = keepTail(`head ${dash}\n${dash.repeat(5)}\nend ${dash}`, max);
        assert.ok(Buffer.byteLength(clipped) <= max, `max ${max}`);
        assert.ok(!clipped.includes("\uFFFD"), `max ${max}`);
    }
});
