import { expect, test } from "vitest";
import { call, claim, create, expectJson, harness, mergeCard, move, result, taskOf, useBoard } from "./support.js";

useBoard();

const pick = () => expectJson(claim(), 200);

async function queued(title) {
    const card = await create(title, { autopilot: true });
    await expectJson(move(card.id, "build"), 200);
    return card;
}

test("a retry after the retry limit runs as attempt four with the note, and keeps the limit raised", async () => {
    const card = await queued("Stubborn");
    await expectJson(result(await pick(), "done"), 200);
    for (const attempt of [1, 2]) {
        await expectJson(result(await pick(), "red"), 200);
        expect((await taskOf(card.id)).task).toMatchObject({ attempt: attempt + 1, column: "build" });
        await expectJson(result(await pick(), "done"), 200);
    }
    const parked = await expectJson(result(await pick(), "red"), 200);
    expect(parked).toMatchObject({ kind: "hold" });
    expect(await taskOf(card.id)).toMatchObject({ task: {
        column: "on_hold", held_from: "validation", run_status: "needs_you", attempt: 3, retry_limit: 3,
        blocker: { code: "retry_limit", detail: "Retry limit reached" }, needs_you_reason: "Retry limit reached",
    } });
    const retried = await expectJson(call(`/tasks/${card.id}/retry`, { method: "POST", body: { notes: "  Use the other parser  " } }), 200);
    expect(retried).toMatchObject({ column: "build", attempt: 4, retry_limit: 4, run_status: "queued",
        retry_notes: "Use the other parser", held_from: null, blocker: null, needs_you_reason: null });
    const again = await pick();
    expect(again.task.attempt).toBe(4);
    const events = await expectJson(call(`/tasks/${card.id}/events`), 200);
    expect(events.find(({ kind }) => kind === "retry")).toMatchObject({
        actor: "paveen", details: { from: "validation", to: "build", notes: "Use the other parser" },
    });
});

test("a red result records the attempt it ran as, and a body attempt does not override it", async () => {
    await queued("Attempt on red");
    await expectJson(result(await pick(), "done"), 200);
    const first = await expectJson(result(await pick(), "red", { attempt: 9 }), 200);
    expect(first.details).toMatchObject({ job: "validation", outcome: "red", from: "validation", to: "build", attempt: 1 });
    await expectJson(result(await pick(), "done"), 200);
    const second = await expectJson(result(await pick(), "red"), 200);
    expect(second.details).toMatchObject({ job: "validation", outcome: "red", attempt: 2 });
});

test("a failed build is retried in place with the same attempt, and a retry needs a card that needs you", async () => {
    const card = await queued("Failed build");
    await expectJson(result(await pick(), "failed", { remarks: "Install failed" }), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ run_status: "needs_you", needs_you_reason: "Install failed",
        blocker: { code: "other", detail: "Install failed" } });
    await expectJson(call(`/tasks/${card.id}/retry`, { method: "POST", body: {} }), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ column: "build", attempt: 1, run_status: "queued", retry_notes: null });
    await expectJson(call(`/tasks/${card.id}/retry`, { method: "POST", body: {} }), 409);
    await expectJson(call(`/tasks/${card.id}/retry`, { method: "POST", body: { notes: "x".repeat(4001) } }), 400);
});

test("a blocker is stored with its links, and leaving needs you clears it", async () => {
    const card = await queued("Blocked");
    const blocker = { code: "merge_conflict", detail: "Conflicts in api.js", step: "merge", links: [{ label: "PR", url: "https://example.test/pull/3" }] };
    await expectJson(result(await pick(), "failed", { blocker }), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ blocker, needs_you_reason: "Conflicts in api.js" });
    await expectJson(move(card.id, "on_hold"), 200);
    expect((await taskOf(card.id)).task.blocker).toBeNull();
});

test("rejects malformed blockers, waits without the waiting outcome, and the waiting outcome without a wait", async () => {
    await queued("Validated input");
    const build = await pick();
    const bad = [
        { code: "nope", detail: "x" }, { code: "other", detail: "  " },
        { code: "other", detail: "ok", links: [{ label: "x", url: "javascript:alert(1)" }] },
        { code: "other", detail: "ok", links: Array.from({ length: 6 }, () => ({ label: "x", url: "https://e.test" })) },
    ];
    for (const blocker of bad) {
        await expectJson(harness(`/tasks/${build.task.id}/result`, {
            epoch: build.lease.epoch_id, body: { job: "build", outcome: "failed", idempotency_key: `bad-${JSON.stringify(blocker)}`, blocker },
        }), 400);
    }
    expect((await taskOf(build.task.id)).task.run_status).toBe("running");
    await expectJson(harness(`/tasks/${build.task.id}/result`, {
        epoch: build.lease.epoch_id, body: { job: "build", outcome: "done", idempotency_key: "wait-no", wait: { code: "network", resume_at: "2026-12-19T12:30:00Z" } },
    }), 400);
    await expectJson(harness(`/tasks/${build.task.id}/result`, {
        epoch: build.lease.epoch_id, body: { job: "build", outcome: "waiting", idempotency_key: "wait-missing" },
    }), 400);
});

test("a red without a gate stores no gate; passed and failed map to ok and failed; done is ok", async () => {
    const card = await queued("Gate");
    await expectJson(result(await pick(), "done"), 200);
    await expectJson(result(await pick(), "red"), 200);
    expect((await taskOf(card.id)).task.last_gate).toBeNull();
    await expectJson(result(await pick(), "done"), 200);
    await expectJson(result(await pick(), "red", { gate: "passed" }), 200);
    expect((await taskOf(card.id)).task.last_gate).toBe("ok");
    await expectJson(result(await pick(), "done"), 200);
    await expectJson(result(await pick(), "red", { gate: "failed" }), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ last_gate: "failed", run_status: "needs_you" });
});

test("merged_at is set when a ship result merges the card and cleared when it leaves In PR", async () => {
    const card = await queued("Merged");
    await mergeCard(await pick());
    expect((await taskOf(card.id)).task.merged_at).toEqual(expect.any(String));
    await expectJson(move(card.id, "todo"), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ merged_at: null, retry_notes: null, retry_limit: 3, column: "todo" });
});

test("a moved-to-To-Do card clears its retry note and drops a raised retry limit", async () => {
    const card = await queued("Note clear");
    await expectJson(result(await pick(), "done"), 200);
    await expectJson(result(await pick(), "red"), 200);
    await expectJson(result(await pick(), "done"), 200);
    await expectJson(result(await pick(), "red"), 200);
    await expectJson(result(await pick(), "done"), 200);
    await expectJson(result(await pick(), "red"), 200);
    await expectJson(call(`/tasks/${card.id}/retry`, { method: "POST", body: { notes: "Again" } }), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ retry_limit: 4, retry_notes: "Again" });
    await expectJson(move(card.id, "todo"), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ retry_limit: 3, retry_notes: null, attempt: 0 });
});

test("the stage timestamp moves only when the column changes", async () => {
    const card = await create("Stage clock", { autopilot: true });
    expect((await taskOf(card.id)).task.stage_entered_at).toBeNull();
    await expectJson(move(card.id, "build"), 200);
    const entered = (await taskOf(card.id)).task.stage_entered_at;
    expect(entered).toEqual(expect.any(String));
    await expectJson(move(card.id, "build", 1), 200);
    expect((await taskOf(card.id)).task.stage_entered_at).toBe(entered);
});
