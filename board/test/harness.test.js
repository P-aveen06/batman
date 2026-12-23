import { expect, test } from "vitest";
import { call, claim, create, expectJson, harness, move, result, seedBuildLease, setTime, useBoard } from "./support.js";

useBoard();

async function queue(title, autopilot = true) {
    const task = await create(title, { autopilot });
    return expectJson(move(task.id, "build"), 200);
}

const picked = () => expectJson(claim(), 200);
const done = (claimed, fields) => expectJson(result(claimed, "done", fields), 200);
const board = () => expectJson(call("/tasks"), 200);
const noLease = { error: "No matching live lease for this task" };

function heartbeat(claimed) {
    return harness(`/tasks/${claimed.task.id}/heartbeat`, { epoch: claimed.lease.epoch_id });
}

test("requires the harness token on every harness route, even when no secret is configured", async () => {
    for (const path of ["/claim", "/health", "/tasks/id/heartbeat", "/tasks/id/events", "/tasks/id/result", "/tasks/id/acceptance-checks"]) {
        expect(await expectJson(harness(path, { auth: false }), 401)).toEqual({ error: "Unauthorized" });
    }
    await expectJson(harness("/claim", { auth: "wrong" }), 401);
    await expectJson(harness("/claim", { overrides: { HARNESS_TOKEN: undefined } }), 401);
    expect((await claim()).status).toBe(204);
});

test("publishes only the latest global health report, without a lease or credential data", async () => {
    expect(await expectJson(call("/health"), 200)).toBeNull();
    const checkedAt = "2026-12-19T12:00:00.000Z";
    setTime(checkedAt);
    const failure = { service: "sonar", status: 401 };
    const status = { healthy: false, failures: [failure], checked_at: checkedAt };
    const body = { healthy: false, failures: [{ ...failure, token: "do not store this" }], token: "also secret" };
    expect(await expectJson(harness("/health", { body }), 200)).toEqual(status);
    expect(await expectJson(call("/health"), 200)).toEqual(status);

    const recovered = { healthy: true, failures: [] };
    const recoveryTime = "2026-12-19T12:05:00.000Z";
    setTime(recoveryTime);
    await expectJson(harness("/health", { body: recovered, auth: "wrong" }), 401);
    await expectJson(harness("/health", { body: { ...recovered, failures: [failure] } }), 400);
    await expectJson(harness("/health", { body: { ...body, failures: [{ ...failure, status: "arbitrary text" }] } }), 400);
    expect(await expectJson(call("/health"), 200)).toEqual(status);
    const saved = await expectJson(harness("/health", { body: recovered }), 200);
    expect(saved).toEqual({ ...recovered, checked_at: recoveryTime });
    expect(await expectJson(call("/health"), 200)).toEqual(saved);
});

test("accepts a failure of either model service, and refuses a service it does not know", async () => {
    for (const service of ["opencode", "openai"]) {
        const body = { healthy: false, failures: [{ service, status: 401 }] };
        expect(await expectJson(harness("/health", { body }), 200)).toEqual({ ...body, checked_at: expect.any(String) });
    }
    await expectJson(harness("/health", { body: { healthy: false, failures: [{ service: "claude", status: 401 }] } }), 400);
});

test("accepts a disk low_space failure only without a project", async () => {
    const disk = { service: "disk", status: "low_space" };
    await expectJson(harness("/health", { body: { healthy: false, failures: [{ ...disk, project: "shelf" }] } }), 400);
    await expectJson(harness("/health", { body: { healthy: false, failures: [{ service: "disk", status: 401 }] } }), 400);
    const saved = await expectJson(harness("/health", { body: { healthy: false, failures: [disk] } }), 200);
    expect(saved).toEqual({ healthy: false, failures: [disk], checked_at: expect.any(String) });
    expect(await expectJson(call("/health"), 200)).toEqual(saved);
});

// With the serial pipeline off, claims use the plain stage priority order (the pre-SERIAL_PIPELINE behaviour).
const claimWithoutSerial = () => expectJson(harness("/claim", { body: { holder: "runner" }, overrides: { SERIAL_PIPELINE: "false" } }), 200);

test("claims in stage priority and position order, skipping cards with live leases", async () => {
    const ship = await queue("Ship first in history");
    await done(await claimWithoutSerial());
    await done(await claimWithoutSerial());
    const validation = await queue("Validation next in history");
    await done(await claimWithoutSerial());
    const build = await queue("Build last in history");
    const buildTop = await queue("At top");
    await expectJson(move(buildTop.id, "build", 1), 200);

    const claims = [];
    for (let i = 0; i < 4; i++) claims.push(await claimWithoutSerial());
    expect(claims.map(({ lease }) => [lease.task_id, lease.job])).toEqual([
        [buildTop.id, "build"], [build.id, "build"], [validation.id, "validation"], [ship.id, "ship"],
    ]);
    expect(claims[0].task.run_status).toBe("running");
    const events = await expectJson(call(`/tasks/${buildTop.id}/events`), 200);
    expect(events[0]).toMatchObject({ kind: "picked_up", actor: "harness", details: { holder: "runner", job: "build" } });
    expect((await claim()).status).toBe(204);
});

test("serial pipeline: a build card waits while another card is validating or in PR", async () => {
    const first = await queue("First card");
    const build = await picked();
    expect(build.lease.task_id).toBe(first.id);
    await done(build);
    const validating = await picked();
    expect([validating.lease.task_id, validating.lease.job]).toEqual([first.id, "validation"]);
    const second = await queue("Second card");
    expect((await claim()).status).toBe(204);
    expect((await claimWithoutSerial()).lease).toMatchObject({ task_id: second.id, job: "build" });
});

test("serial pipeline: a build card is allowed once the other card needs you", async () => {
    const first = await queue("Failing card");
    await done(await picked());
    const validating = await picked();
    expect(validating.lease.task_id).toBe(first.id);
    const second = await queue("Waiting card");
    expect((await claim()).status).toBe(204);
    await expectJson(result(validating, "failed", { remarks: "Needs a person" }), 200);
    const claimed = await picked();
    expect(claimed.lease).toMatchObject({ task_id: second.id, job: "build" });
});

test("serial pipeline: a card's own red retry is not blocked by itself", async () => {
    const task = await queue("Retry card");
    await done(await picked());
    await expectJson(result(await picked(), "red"), 200);
    const retry = await picked();
    expect(retry.lease).toMatchObject({ task_id: task.id, job: "build" });
    expect(retry.task.attempt).toBe(2);
});

// Makes a card a queued retry in Build (attempt 2), with nothing else in Build or Validation.
async function retryInBuild(title) {
    const task = await queue(title);
    await done(await picked());
    await expectJson(result(await picked(), "red"), 200);
    return task;
}

// A retry waits in Build with a fresh card moved above it.
async function retryAboveFresh() {
    const retry = await retryInBuild("Retry card");
    const fresh = await queue("Fresh card");
    await expectJson(move(fresh.id, "build", 1), 200);
    return { retry, fresh };
}

test("serial pipeline: a retry in Build is claimed before a fresh card above it", async () => {
    const { retry } = await retryAboveFresh();
    const claimed = await picked();
    expect(claimed.lease).toMatchObject({ task_id: retry.id, job: "build" });
    expect(claimed.task.attempt).toBe(2);
});

test("serial pipeline: a fresh card waits while the retry runs with a live lease", async () => {
    await retryAboveFresh();
    await picked();
    expect((await claim()).status).toBe(204);
});

test("serial pipeline: an expired-lease retry is re-claimed before a fresh card above it", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const { retry } = await retryAboveFresh();
    const first = await picked();
    setTime(first.lease.expires_at);
    const reclaimed = await picked();
    expect(reclaimed.lease).toMatchObject({ task_id: retry.id, job: "build" });
    expect(reclaimed.lease.epoch_id).not.toBe(first.lease.epoch_id);
});

test("serial pipeline: a fresh card is claimed once the retry needs you", async () => {
    const { fresh } = await retryAboveFresh();
    await expectJson(result(await picked(), "failed", { remarks: "Needs a person" }), 200);
    expect((await picked()).lease).toMatchObject({ task_id: fresh.id, job: "build" });
});

test("serial pipeline: a fresh card is claimed once the retry is on hold", async () => {
    const { retry, fresh } = await retryAboveFresh();
    await expectJson(move(retry.id, "on_hold"), 200);
    expect((await picked()).lease).toMatchObject({ task_id: fresh.id, job: "build" });
});

test("serial pipeline: a fresh card is claimed once the retry has finished", async () => {
    const { retry, fresh } = await retryAboveFresh();
    await done(await picked());
    const validating = await picked();
    expect(validating.lease).toMatchObject({ task_id: retry.id, job: "validation" });
    await done(validating, { remarks: "Green" });
    const shipping = await picked();
    expect(shipping.lease).toMatchObject({ task_id: retry.id, job: "ship" });
    await done(shipping, { pr_url: "https://example.test/pull/11", pr_number: 11 });
    expect((await picked()).lease).toMatchObject({ task_id: fresh.id, job: "build" });
});

test("serial pipeline: retries go by position and never block each other", async () => {
    const older = await retryInBuild("Older retry");
    await expectJson(move(older.id, "on_hold"), 200);
    const newer = await retryInBuild("Newer retry");
    await expectJson(move(older.id, "build"), 200);
    const first = await picked();
    expect(first.lease).toMatchObject({ task_id: newer.id, job: "build" });
    expect(first.task.attempt).toBe(2);
    expect((await picked()).lease).toMatchObject({ task_id: older.id, job: "build" });
});

test("serial pipeline off: a fresh card above a retry is claimed first, as before", async () => {
    const { retry, fresh } = await retryAboveFresh();
    expect((await claimWithoutSerial()).lease).toMatchObject({ task_id: fresh.id, job: "build" });
    expect((await claimWithoutSerial()).lease).toMatchObject({ task_id: retry.id, job: "build" });
});

test("extends leases and reclaims at expiry with a new epoch", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const task = await queue("Lease recovery");
    const first = await picked();
    expect(first.lease).toMatchObject({ task_id: task.id, expires_at: "2026-12-19T12:05:00.000Z" });
    setTime("2026-12-19T12:01:00.000Z");
    expect(await expectJson(heartbeat(first), 200)).toEqual({ hold_requested: false });
    setTime("2026-12-19T12:05:59.999Z");
    expect((await claim()).status).toBe(204);
    setTime("2026-12-19T12:06:00.000Z");
    await expectJson(heartbeat(first), 409);
    const reclaimed = await expectJson(claim("replacement"), 200);
    expect(reclaimed.lease).toMatchObject({ task_id: task.id, holder: "replacement", expires_at: "2026-12-19T12:11:00.000Z" });
    expect(reclaimed.lease.epoch_id).not.toBe(first.lease.epoch_id);
    await expectJson(heartbeat(first), 409);
    await expectJson(result(first, "done"), 409);
    await done(reclaimed);
});

test("requires a lease epoch to heartbeat even when the lease is live", async () => {
    const task = await queue("Missing heartbeat epoch");
    await picked();
    expect(await expectJson(harness(`/tasks/${task.id}/heartbeat`), 409)).toEqual(noLease);
});

test("returns stored harness events for repeated keys without inserting duplicates", async () => {
    const task = await create("Journal");
    const epoch = await seedBuildLease(task.id);
    const path = `/tasks/${task.id}/events`;
    const body = { kind: "plan", summary: "Wrote a plan", actor: "planner", details: { steps: 2 }, idempotency_key: "planner:1" };
    const [first, second] = await Promise.all([
        expectJson(harness(path, { body, epoch }), 200),
        expectJson(harness(path, { body, epoch }), 200),
    ]);
    expect(first).toMatchObject(body);
    expect(second).toEqual(first);
    expect(await expectJson(harness(path, { epoch, body: { ...body, summary: "Not an update" } }), 200)).toEqual(first);
    const timeline = await expectJson(call(path), 200);
    expect(timeline).toEqual([first, expect.objectContaining({ kind: "created" })]);
    await expectJson(harness(path, { epoch, body: { ...body, idempotency_key: "" } }), 400);
    await expectJson(harness("/tasks/missing/events", { epoch, body: { ...body, idempotency_key: "unused" } }), 404);
});

const journalEntry = { kind: "plan", summary: "Wrote a plan", actor: "planner", idempotency_key: "leased-plan" };

function postJournal(id, epoch) {
    return harness(`/tasks/${id}/events`, { body: journalEntry, epoch });
}

test.each([["missing", undefined], ["wrong", "different-epoch"]])("rejects a new harness event with a %s epoch", async (_, epoch) => {
    const task = await queue("Fenced journal");
    await picked();
    expect(await expectJson(postJournal(task.id, epoch), 409)).toEqual(noLease);
});

test("rejects a new harness event when its lease expires", async () => {
    const task = await queue("Expired journal lease");
    const { lease } = await picked();
    setTime(lease.expires_at);
    expect(await expectJson(postJournal(task.id, lease.epoch_id), 409)).toEqual(noLease);
});

test("replays a saved harness event without an epoch after lease release", async () => {
    const task = await queue("Journal replay");
    const build = await picked();
    const saved = await expectJson(postJournal(task.id, build.lease.epoch_id), 200);
    await done(build);
    expect(await expectJson(postJournal(task.id), 200)).toEqual(saved);
});

const checksKey = "initial-checks";

function saveChecks({ task, lease }, body, options = {}) {
    return harness(`/tasks/${task.id}/acceptance-checks`, { body, epoch: lease.epoch_id, ...options });
}

test("saves first-attempt acceptance checks with an idempotent timeline event and card response", async () => {
    const task = await queue("Acceptance checks");
    const build = await picked();
    const body = { acceptance_checks: ["Tests pass", { label: "Check focus" }], idempotency_key: checksKey };
    const [saved, concurrent] = await Promise.all([
        expectJson(saveChecks(build, body), 200),
        expectJson(saveChecks(build, body), 200),
    ]);
    expect(saved).toEqual({ ...build.task, acceptance_checks: body.acceptance_checks });
    expect(concurrent).toEqual(saved);
    const next = { acceptance_checks: [], idempotency_key: "cleared-checks" };
    await expectJson(saveChecks(build, next), 200);
    expect(await expectJson(saveChecks(build, { ...next, idempotency_key: checksKey }), 200)).toEqual(saved);
    expect((await board()).build[0].acceptance_checks).toEqual([]);
    const timeline = await expectJson(call(`/tasks/${task.id}/events`), 200);
    const initial = timeline.filter(({ idempotency_key }) => idempotency_key === checksKey);
    expect(initial).toMatchObject([{
        actor: "harness", kind: "acceptance_checks", summary: "Saved 2 acceptance checks",
    }]);
    expect(initial[0].details).toEqual({ count: 2 });
});

test("requires a live Build lease to save acceptance checks", async () => {
    await queue("Fenced acceptance checks");
    const build = await picked();
    const body = { acceptance_checks: [], idempotency_key: checksKey };
    await expectJson(saveChecks(build, body, { epoch: undefined }), 409);
    await expectJson(saveChecks(build, body, { epoch: "wrong" }), 409);
    setTime(build.lease.expires_at);
    await expectJson(saveChecks(build, body), 409);
    await done(await picked());
    expect(await expectJson(saveChecks(await picked(), body), 409)).toEqual(noLease);
});

test("freezes acceptance checks on later Build attempts", async () => {
    await queue("Frozen acceptance checks");
    await done(await picked());
    await expectJson(result(await picked(), "red"), 200);
    const retry = await picked();
    expect(retry.task.attempt).toBe(2);
    const body = { acceptance_checks: [], idempotency_key: checksKey };
    expect(await expectJson(saveChecks(retry, body), 409)).toEqual({ error: "Acceptance checks are frozen after attempt 1" });
});

test("validates the acceptance-checks array and idempotency key without validating array entries", async () => {
    await queue("Invalid acceptance checks");
    const build = await picked();
    for (const acceptance_checks of [undefined, null, {}, "Check", 1]) {
        expect(await expectJson(saveChecks(build, { acceptance_checks, idempotency_key: checksKey }), 400))
            .toEqual({ error: "Invalid acceptance_checks" });
    }
    await expectJson(saveChecks(build, { acceptance_checks: [], idempotency_key: " " }), 400);
    await expectJson(saveChecks(build, { acceptance_checks: [null, 1], idempotency_key: checksKey }), 200);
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
    expect((await board()).on_hold[0]).toMatchObject({ id: task.id, attempt: 3, held_from: "validation", run_status: "needs_you",
        needs_you_reason: "Retry limit reached" });
    expect((await expectJson(call("/usage"), 200)).used).toBe(1);
    expect(await expectJson(move(task.id, "todo"), 200)).toMatchObject({ attempt: 0, run_status: "idle" });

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
    const remarks = "Dependency install failed; see .nightshift/install.log";
    const failed = await expectJson(result(build, "failed", { remarks }), 200);
    expect(failed.details).toMatchObject({ outcome: "failed", remarks });
    expect((await board()).build[0]).toMatchObject({ id: task.id, run_status: "needs_you", remarks, needs_you_reason: remarks });
    expect((await claim()).status).toBe(204);
    expect(await expectJson(move(task.id, "build", 1), 200)).toMatchObject({ run_status: "needs_you", needs_you_reason: remarks });
    expect(await expectJson(move(task.id, "on_hold"), 200)).toMatchObject({ run_status: "paused", needs_you_reason: null });
    expect(await expectJson(move(task.id, "build"), 200)).toMatchObject({ run_status: "queued", needs_you_reason: null });
    expect((await board()).build[0].needs_you_reason).toBeNull();
    expect(await expectJson(call(`/tasks/${task.id}/events`), 200)).toContainEqual(failed);
    await expectJson(harness("/tasks/missing/result", { body: { job: "build", outcome: "done", idempotency_key: "missing" } }), 404);
});
