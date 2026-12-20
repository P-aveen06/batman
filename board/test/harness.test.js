import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { call, claim, create, expectJson, harness, move, result, setTime, useBoard } from "./support.js";

useBoard();

async function queue(title, autopilot = true) {
    const task = await create(title, { autopilot });
    return expectJson(move(task.id, "build"), 200);
}

const picked = () => expectJson(claim(), 200);
const done = (claimed, fields) => expectJson(result(claimed, "done", fields), 200);
const board = () => expectJson(call("/tasks"), 200);

function heartbeat(claimed) {
    return harness(`/tasks/${claimed.task.id}/heartbeat`, { epoch: claimed.lease.epoch_id });
}

test("requires the harness token on every harness route, even when no secret is configured", async () => {
    for (const path of ["/claim", "/tasks/id/heartbeat", "/tasks/id/events", "/tasks/id/result"]) {
        expect(await expectJson(harness(path, { auth: false }), 401)).toEqual({ error: "Unauthorized" });
    }
    await expectJson(harness("/tasks/id/acceptance-checks", { method: "PUT", auth: false }), 401);
    await expectJson(harness("/claim", { auth: "wrong" }), 401);
    await expectJson(harness("/claim", { overrides: { HARNESS_TOKEN: undefined } }), 401);
    expect((await claim()).status).toBe(204);
});

test("claims in stage priority and position order, skipping cards with live leases", async () => {
    const ship = await queue("Ship first in history");
    await done(await picked());
    await done(await picked());
    const validation = await queue("Validation next in history");
    await done(await picked());
    const build = await queue("Build last in history");
    const buildTop = await queue("At top");
    await expectJson(move(buildTop.id, "build", 1), 200);

    const claims = [];
    for (let i = 0; i < 4; i++) claims.push(await picked());
    expect(claims.map(({ lease }) => [lease.task_id, lease.job])).toEqual([
        [buildTop.id, "build"], [build.id, "build"], [validation.id, "validation"], [ship.id, "ship"],
    ]);
    expect(claims[0].task.run_status).toBe("running");
    const events = await expectJson(call(`/tasks/${buildTop.id}/events`), 200);
    expect(events[0]).toMatchObject({ kind: "picked_up", actor: "harness", details: { holder: "runner", job: "build" } });
    expect((await claim()).status).toBe(204);
});

test("extends leases and reclaims at expiry with a new epoch", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const task = await queue("Lease recovery");
    expect((await board()).build[0]).toMatchObject({ stalled: false, stalled_since: null });
    const first = await picked();
    expect(first.lease).toMatchObject({ task_id: task.id, expires_at: "2026-12-19T12:05:00.000Z" });
    setTime("2026-12-19T12:01:00.000Z");
    expect(await expectJson(heartbeat(first), 200)).toEqual({ hold_requested: false });
    setTime("2026-12-19T12:05:59.999Z");
    expect((await claim()).status).toBe(204);
    expect((await board()).build[0].stalled).toBe(false);
    setTime("2026-12-19T12:06:00.000Z");
    expect((await board()).build[0]).toMatchObject({ stalled: true, stalled_since: "2026-12-19T12:06:00.000Z" });
    await expectJson(heartbeat(first), 409);
    const reclaimed = await expectJson(claim("replacement"), 200);
    expect(reclaimed.lease).toMatchObject({ task_id: task.id, holder: "replacement", expires_at: "2026-12-19T12:11:00.000Z" });
    expect(reclaimed.lease.epoch_id).not.toBe(first.lease.epoch_id);
    expect((await board()).build[0].stalled).toBe(false);
    await expectJson(heartbeat(first), 409);
    await expectJson(result(first, "done"), 409);
    await done(reclaimed);
});

test("marks a running card with no lease as stalled and can reclaim it", async () => {
    const task = await queue("Missing lease");
    await picked();
    await env.DB.prepare("DELETE FROM leases WHERE task_id = ?").bind(task.id).run();
    expect((await board()).build[0]).toMatchObject({ stalled: true, stalled_since: null });
    expect((await picked()).task.id).toBe(task.id);
    expect((await board()).build[0].stalled).toBe(false);
});

test("reclaims expired running cards by expiry before queued Build cards", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const validation = await queue("Validation crashed");
    await done(await picked());
    const oldest = await picked();
    setTime("2026-12-19T12:01:00.000Z");
    const build = await queue("Build crashed");
    await picked();
    const queued = await queue("Build waiting");
    setTime("2026-12-19T12:06:00.000Z");
    const reclaimed = await picked();
    expect(reclaimed.lease).toMatchObject({ task_id: validation.id, job: "validation" });
    expect(reclaimed.lease.epoch_id).not.toBe(oldest.lease.epoch_id);
    expect((await picked()).task.id).toBe(build.id);
    expect((await picked()).task.id).toBe(queued.id);
});

test("checks any supplied event epoch, including on replay, while allowing token-only calls", async () => {
    const task = await queue("Event lease");
    const { lease } = await picked();
    const path = `/tasks/${task.id}/events`;
    const body = { kind: "plan", summary: "Plan", actor: "planner", idempotency_key: "event:lease" };
    for (const epoch of ["wrong", ""]) await expectJson(harness(path, { body, epoch }), 409);
    expect(await expectJson(harness(path, { body, epoch: lease.epoch_id }), 200)).toMatchObject(body);
    setTime(lease.expires_at);
    await expectJson(harness(path, { body, epoch: lease.epoch_id }), 409);
    expect(await expectJson(harness(path, { body }), 200)).toMatchObject(body);
});

function setChecks(id, checks, epoch, key = "planner:acceptance") {
    return harness(`/tasks/${id}/acceptance-checks`, { method: "PUT", epoch, body: { checks, idempotency_key: key } });
}

test("requires a live epoch and validates acceptance check object count and UTF-8 size", async () => {
    const task = await queue("Validate checks");
    const { lease } = await picked();
    await expectJson(setChecks(task.id, []), 409);
    await expectJson(setChecks(task.id, [], "wrong"), 409);
    const badChecks = [undefined, null, {}, [null], ["manual"], [[]], Array.from({ length: 21 }, () => ({})),
        [{ text: "é".repeat(1020) }]];
    for (const checks of badChecks) await expectJson(setChecks(task.id, checks, lease.epoch_id), 400);
    await expectJson(setChecks(task.id, [], lease.epoch_id, " "), 400);
    setTime(lease.expires_at);
    await expectJson(setChecks(task.id, [], lease.epoch_id), 409);
    expect((await board()).build[0].acceptance_checks).toEqual([]);
});

test("stores and logs acceptance checks once without releasing the lease", async () => {
    const task = await queue("Save checks");
    const claimed = await picked();
    const epoch = claimed.lease.epoch_id;
    const checks = [
        { kind: "manual", text: "Review the board" },
        { kind: "http", method: "POST", path: "/api/todos", body: {}, expect_status: 400 },
    ];
    const [entry, replay] = await Promise.all([
        expectJson(setChecks(task.id, checks, epoch), 200), expectJson(setChecks(task.id, checks, epoch), 200),
    ]);
    expect(entry).toMatchObject({ task_id: task.id, kind: "acceptance_checks", actor: "harness", summary: "Planner set 2 acceptance checks" });
    expect(replay).toEqual(entry);
    expect(await expectJson(setChecks(task.id, [], epoch), 200)).toEqual(entry);
    expect((await board()).build[0].acceptance_checks).toEqual(checks);
    const timeline = await expectJson(call(`/tasks/${task.id}/events`), 200);
    expect(timeline.filter(({ kind }) => kind === "acceptance_checks")).toEqual([entry]);
    await expectJson(heartbeat(claimed), 200);
    const max = Array.from({ length: 20 }, () => ({ text: "x".repeat(2037) }));
    await expectJson(setChecks(task.id, max, epoch, "planner:max"), 200);
    expect((await board()).build[0].acceptance_checks).toEqual(max);
    await expectJson(setChecks(task.id, [], epoch, "planner:clear"), 200);
    expect((await board()).build[0].acceptance_checks).toEqual([]);
});

test("returns stored harness events for repeated keys without inserting duplicates", async () => {
    const task = await create("Journal");
    const path = `/tasks/${task.id}/events`;
    const body = { kind: "plan", summary: "Wrote a plan", actor: "planner", details: { steps: 2 }, idempotency_key: "planner:1" };
    const [first, second] = await Promise.all([
        expectJson(harness(path, { body }), 200),
        expectJson(harness(path, { body }), 200),
    ]);
    expect(first).toMatchObject(body);
    expect(second).toEqual(first);
    expect(await expectJson(harness(path, { body: { ...body, summary: "Not an update" } }), 200)).toEqual(first);
    const timeline = await expectJson(call(path), 200);
    expect(timeline).toEqual([first, expect.objectContaining({ kind: "created" })]);
    await expectJson(harness(path, { body: { ...body, idempotency_key: "" } }), 400);
    await expectJson(harness("/tasks/missing/events", { body: { ...body, idempotency_key: "unused" } }), 404);
});

test("advances autopilot through Build, Validation, and Ship without charging extra runs", async () => {
    const task = await queue("Autopilot");
    const build = await picked();
    const [first, replay] = await Promise.all([done(build, { branch: "nightshift/task" }), done(build, { branch: "nightshift/task" })]);
    expect(first).toMatchObject({ kind: "result", details: { from: "build", to: "validation" } });
    expect(replay).toEqual(first);
    expect((await board()).validation[0]).toMatchObject({ id: task.id, branch: "nightshift/task", run_status: "queued" });

    const validation = await done(await picked(), { remarks: "Green" });
    expect(validation.details.to).toBe("in_pr");
    const fields = { pr_url: "https://example.test/pull/10", pr_number: 10 };
    expect(await done(await picked(), fields)).toMatchObject({ kind: "pr_opened" });
    expect((await board()).in_pr[0]).toMatchObject({ id: task.id, run_status: "done", remarks: "Green", ...fields });
    expect((await claim()).status).toBe(204);
    expect((await expectJson(call("/usage"), 200)).used).toBe(1);
});

test("allows manual advancement on green but advances fixes and caps retries without autopilot", async () => {
    const task = await queue("Manual", false);
    await done(await picked());
    expect((await board()).build[0]).toMatchObject({ id: task.id, attempt: 1, run_status: "done" });
    await expectJson(move(task.id, "validation"), 200);
    await expectJson(move(task.id, "in_pr"), 409);
    for (const attempt of [2, 3]) {
        await expectJson(result(await picked(), "red"), 200);
        expect((await board()).build[0]).toMatchObject({ id: task.id, attempt, run_status: "queued" });
        await done(await picked());
        expect((await board()).validation[0]).toMatchObject({ id: task.id, attempt, run_status: "queued" });
    }
    await expectJson(result(await picked(), "red"), 200);
    expect((await board()).on_hold[0]).toMatchObject({ id: task.id, attempt: 3, held_from: "validation", run_status: "needs_you" });
    expect((await expectJson(call("/usage"), 200)).used).toBe(1);
    expect(await expectJson(move(task.id, "todo"), 200)).toMatchObject({ attempt: 0, run_status: "idle", run_number: 2 });
    const [moved] = await expectJson(call(`/tasks/${task.id}/events`), 200);
    expect(moved).toMatchObject({ kind: "moved", details: { from: "on_hold", to: "todo", run_number_before: 1, run_number: 2 } });

    await expectJson(move(task.id, "build"), 200);
    await done(await picked());
    await expectJson(move(task.id, "validation"), 200);
    await done(await picked());
    expect((await board()).validation[0].run_status).toBe("done");
    expect(await expectJson(move(task.id, "in_pr"), 200)).toMatchObject({ run_status: "queued" });
});

test("parks after a running job's current step and re-queues on resume", async () => {
    const task = await queue("Park while working");
    const build = await picked();
    await expectJson(move(task.id, "todo"), 409);
    const pending = await expectJson(move(task.id, "on_hold"), 200);
    expect(pending).toMatchObject({ column: "build", run_status: "running", hold_requested: true });
    expect(await expectJson(heartbeat(build), 200)).toEqual({ hold_requested: true });
    await expectJson(result(build, "paused"), 200);
    expect((await board()).on_hold[0]).toMatchObject({ column: "on_hold", run_status: "paused", held_from: "build", hold_requested: false });
    await expectJson(heartbeat(build), 409);
    const resumed = await expectJson(move(task.id, "build", 1), 200);
    expect(resumed).toMatchObject({ column: "build", run_status: "queued", held_from: null });
    expect((await expectJson(call("/usage"), 200)).used).toBe(2);
});

test("rejects wrong jobs or invalid results without releasing the lease, and records a failed job", async () => {
    const task = await queue("Fail a job");
    const build = await picked();
    await expectJson(result(build, "done", { job: "ship" }), 409);
    await expectJson(result(build, "red"), 409);
    await expectJson(result(build, "done", { pr_number: -1 }), 400);
    await expectJson(result(build, "failed", { remarks: "Build failed" }), 200);
    expect((await board()).build[0]).toMatchObject({ id: task.id, run_status: "needs_you", remarks: "Build failed" });
    expect((await claim()).status).toBe(204);
    await expectJson(harness("/tasks/missing/result", { body: { job: "build", outcome: "done", idempotency_key: "missing" } }), 404);
});
