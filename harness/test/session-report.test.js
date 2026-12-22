import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { countFiles, endSession, sendSummaries, startSession } from "../lib/session-report.js";
import { git } from "./fixtures/jobs-support.js";

const secret = "fake-session-secret-42";
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;
const endedAt = "2026-01-01T00:02:00.000Z";

function fakeRun({ fail = false } = {}) {
    const posts = [];
    const warnings = [];
    const run = {
        card: 42, leaseEpoch: "epoch-9", attempt: 2,
        board: {
            async session(id, epoch, body) {
                if (fail) throw new Error(`Board rejected ${secret}`);
                posts.push({ id, epoch, body });
            },
        },
        log: { warn: (event, entry) => warnings.push({ event, entry }) },
        errorText: (error) => error.message.replaceAll(secret, "[redacted]"),
        clean: (text) => text.replaceAll(secret, "[redacted]"),
    };
    return { run, posts, warnings };
}

const completed = {
    ok: true, exitClassification: "success", endedAt, actions: { read: 2, command: 1, edit: 1, other: 0 },
    usage: { session: { input_tokens: 30, output_tokens: 8, estimated_usd_micros: 1250 } }, finalText: "Done",
};

test("a completed session posts its start, then its end with tokens, cost, actions and files", async () => {
    const { run, posts } = fakeRun();
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "write", model: "test-model" });
    await endSession(run, base, { tirion: completed, filesChanged: 3 });
    assert.deepEqual(posts.map(({ id, epoch }) => [id, epoch]), [[42, "epoch-9"], [42, "epoch-9"]]);
    assert.match(base.started_at, iso);
    assert.deepEqual(posts[0].body, { session_id: "nightshift-abc", attempt: 2, purpose: "write", model: "test-model", started_at: base.started_at });
    assert.deepEqual(posts[1].body, {
        session_id: "nightshift-abc", attempt: 2, purpose: "write", model: "test-model", started_at: base.started_at,
        ended_at: endedAt, result: "completed", tokens: { input: 30, output: 8 }, estimated_usd: 0.00125,
        actions: { read: 2, command: 1, edit: 1, other: 0 }, files_changed: 3,
    });
});

test("a session that reported no tokens, cost, actions or commit posts only what it knows", async () => {
    const { run, posts } = fakeRun();
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "fix", model: "test-model" });
    await endSession(run, base, { tirion: { ok: false, exitClassification: "incomplete", endedAt, usage: { session: {} }, actions: null } });
    assert.deepEqual(posts[1].body, {
        session_id: "nightshift-abc", attempt: 2, purpose: "fix", model: "test-model", started_at: base.started_at,
        ended_at: endedAt, result: "failed",
    });
});

test("tokens that Tirion did not count are left out, not sent as 0", async () => {
    const { run, posts } = fakeRun();
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "write", model: "test-model" });
    const tirion = { ...completed, usage: { session: { input_tokens: 30, cached_input_tokens: 0 } } };
    await endSession(run, base, { tirion });
    assert.deepEqual(posts[1].body.tokens, { input: 30, cached: 0 });
    assert.equal("estimated_usd" in posts[1].body, false);
});

test("a session that was aborted by a lost lease, a hold or shutdown ends as interrupted, even after Tirion completed", async () => {
    const { run, posts } = fakeRun();
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "write", model: "test-model" });
    await endSession(run, base, { tirion: completed, aborted: true });
    assert.equal(posts[1].body.result, "interrupted");
});

test("a usage limit or an outage interrupts the session, a timeout is timed_out, and any other failure is failed", async () => {
    const { run, posts } = fakeRun();
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "write", model: "test-model" });
    await endSession(run, base, { failure: Object.assign(new Error("limit reached"), { failureKind: "limit" }) });
    await endSession(run, base, { tirion: { ok: false, exitClassification: "timed_out", endedAt, usage: { session: {} } } });
    await endSession(run, base, { failure: new Error("unexpected") });
    assert.deepEqual(posts.slice(1).map(({ body }) => body.result), ["interrupted", "timed_out", "failed"]);
    assert.match(posts[1].body.ended_at, iso);
    assert.equal(posts[2].body.ended_at, endedAt);
    assert.match(posts[3].body.ended_at, iso);
});

test("each failed board post is logged as one warning with a scrubbed reason, and never throws", async () => {
    const { run, warnings } = fakeRun({ fail: true });
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "write", model: "test-model" });
    await endSession(run, base, { tirion: completed, filesChanged: 1 });
    await sendSummaries(run, [{ session: base, finalText: "Done" }]);
    assert.deepEqual(warnings.map(({ event, entry }) => [event, entry.details.reason]), [
        ["recovery", "session_report_failed"], ["recovery", "session_report_failed"], ["recovery", "session_report_failed"],
    ]);
    assert.equal(warnings[0].entry.details.error, "Board rejected [redacted]");
    assert.ok(!JSON.stringify(warnings).includes(secret));
});

test("a summary is the scrubbed final text cut to 2,000 characters, and a step without a session or text sends nothing", async () => {
    const { run, posts } = fakeRun();
    const base = await startSession(run, { alias: "nightshift-abc", purpose: "write", model: "test-model" });
    const finalText = `${secret} ${"é".repeat(2_500)}`;
    await sendSummaries(run, [{ session: base, finalText }, "skipped", { finalText: "no session" }, { session: base, finalText: "" }]);
    assert.equal(posts.length, 2);
    const { summary, ...fields } = posts[1].body;
    assert.deepEqual(fields, { session_id: "nightshift-abc", attempt: 2, purpose: "write", model: "test-model", started_at: base.started_at });
    assert.equal(Array.from(summary).length, 2_000);
    assert.ok(summary.startsWith("[redacted] "));
    assert.ok(!summary.includes(secret));
});

test("countFiles counts the files of a commit, and leaves the count out when the commit cannot be read", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-session-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    git(dir, "init", "-q");
    writeFileSync(join(dir, "a.txt"), "a\n");
    writeFileSync(join(dir, "b.txt"), "b\n");
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--no-gpg-sign", "-q", "-m", "Two files");
    assert.equal(await countFiles(dir, git(dir, "rev-parse", "HEAD")), 2);
    assert.equal(await countFiles(dir, "0".repeat(40)), undefined);
});
