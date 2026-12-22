import { expect, test } from "vitest";
import {
    call, claim, claimIn, create, expectJson, harness, moduleOf, move, project, result, running, setTime, subtask, taskOf,
    useBoard,
} from "./support.js";

useBoard();

const status = () => expectJson(call("/status"), 200);
const runLog = (query = "") => expectJson(call(`/run-log${query}`), 200);
const pauseStarts = (log) => log.timeline.filter(({ kind }) => kind === "pause").map(({ code, started_at }) => [code, started_at]);

async function buildCard(title) {
    const card = await create(title, { autopilot: true });
    await expectJson(move(card.id, "build"), 200);
    return card;
}

test("a finished card's span counts as played time from its claim to its result", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    await buildCard("Played");
    const picked = await expectJson(claim(), 200);
    setTime("2026-12-19T12:02:00.000Z");
    await expectJson(result(picked, "done"), 200);
    const log = await runLog();
    expect(log.totals).toMatchObject({ played_ms: 120_000, unplugged_ms: 0, stops: 0 });
    expect(log.started_at).toBe("2026-12-19T12:00:00.000Z");
    expect(log.timeline).toEqual([expect.objectContaining({ kind: "work", played_ms: 120_000, ended_at: "2026-12-19T12:02:00.000Z" })]);
    expect(log.tasks[0]).toMatchObject({ played_ms: 120_000, outcome: "queued", attempt: 1 });
});

test("to shows the log as it was at that time: later work is left out and one still going is cut", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    await buildCard("Card");
    const first = await expectJson(claim(), 200);
    setTime("2026-12-19T12:02:00.000Z");
    await expectJson(result(first, "done"), 200);
    setTime("2026-12-19T12:02:20.000Z");
    const second = await expectJson(claim(), 200);
    setTime("2026-12-19T12:02:50.000Z");
    await expectJson(result(second, "done"), 200);

    const earlier = await runLog("?to=2026-12-19T12:01:00.000Z");
    expect(earlier.now).toBe("2026-12-19T12:01:00.000Z");
    expect(earlier.totals).toMatchObject({ played_ms: 60_000, stops: 0 });
    expect(earlier.timeline).toHaveLength(1);
    const later = await runLog("?from=2026-12-19T12:02:10.000Z");
    expect(later.totals).toMatchObject({ played_ms: 30_000, stops: 0 });
    expect(await runLog("?to=2026-12-19T12:30:00.000Z")).toEqual(await runLog());
    await expectJson(call("/run-log?to=soon"), 400);
});

test("a crashed card counts only to its last heartbeat once its lease has expired", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const card = await buildCard("Crashed");
    const first = await expectJson(claim(), 200);
    setTime("2026-12-19T12:03:00.000Z");
    await expectJson(harness(`/tasks/${card.id}/heartbeat`, { epoch: first.lease.epoch_id }), 200);
    setTime("2026-12-19T12:10:00.000Z");
    await expectJson(claim("replacement"), 200);
    const log = await runLog();
    expect(log.totals.played_ms).toBe(180_000);
    expect(log.tasks[0]).toMatchObject({ outcome: "building", ended_at: null });
});

test("a waiting card stops the clock; its wait is one pause that names the card", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const card = await buildCard("Limited");
    const picked = await expectJson(claim(), 200);
    setTime("2026-12-19T12:01:00.000Z");
    await expectJson(result(picked, "waiting", { wait: { code: "usage_limit", resume_at: "2026-12-19T12:30:00.000Z" } }), 200);
    await expectJson(harness("/status", { body: { state: "waiting", code: "usage_limit", resume_at: "2026-12-19T12:30:00.000Z" } }), 200);
    expect(await status()).toMatchObject({ harness: { state: "waiting", code: "usage_limit",
        resume_at: "2026-12-19T12:30:00.000Z", since: "2026-12-19T12:01:00.000Z" } });
    setTime("2026-12-19T12:31:00.000Z");
    await expectJson(claim(), 200);
    const log = await runLog();
    expect(log.totals).toMatchObject({ played_ms: 60_000, unplugged_ms: 1_800_000, stops: 1 });
    expect(log.timeline.find(({ kind }) => kind === "pause")).toMatchObject({
        code: "usage_limit", started_at: "2026-12-19T12:01:00.000Z", ended_at: "2026-12-19T12:31:00.000Z",
        during: { task_id: card.id, title: "Limited" },
    });
});

test("a silent harness is offline after three minutes, shown as an open pause, and a later claim closes it as one stop", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    expect((await claim()).status).toBe(204);
    setTime("2026-12-19T12:10:00.000Z");
    expect(await status()).toMatchObject({ harness: { state: "offline", code: "offline", since: "2026-12-19T12:00:00.000Z" } });
    const open = await runLog();
    expect(open.totals).toMatchObject({ unplugged_ms: 600_000, stops: 0 });
    expect(pauseStarts(open)).toEqual([["offline", "2026-12-19T12:00:00.000Z"]]);
    setTime("2026-12-19T12:12:00.000Z");
    expect((await claim()).status).toBe(204);
    expect(await status()).toMatchObject({ harness: { state: "idle" } });
    expect(await runLog()).toMatchObject({ totals: { unplugged_ms: 720_000, stops: 1 } });
});

test("parallel calls after a silence record the offline gap once", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    expect((await claim()).status).toBe(204);
    setTime("2026-12-19T12:10:00.000Z");
    await Promise.all([claim("a"), claim("b"), claim("c")]);
    expect(await runLog()).toMatchObject({ totals: { unplugged_ms: 600_000, stops: 1 } });
});

test("a harness restart sends since, and the silence before it is recorded once with its code", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    expect((await claim()).status).toBe(204);
    setTime("2026-12-19T12:02:00.000Z");
    expect((await claim()).status).toBe(204);
    setTime("2026-12-19T12:20:00.000Z");
    await expectJson(harness("/status", { body: { state: "running", since: "2026-12-19T12:02:00.000Z" } }), 200);
    expect(await runLog()).toMatchObject({ totals: { unplugged_ms: 1_080_000, stops: 1 } });
    setTime("2026-12-19T12:21:00.000Z");
    await expectJson(harness("/status", { body: { state: "running", since: "2026-12-19T12:20:30.000Z" } }), 200);
    expect(await runLog()).toMatchObject({ totals: { unplugged_ms: 1_110_000, stops: 2 } });
});

test("a restart whose since falls inside a short quiet time records only the gap since the last sign of life", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    expect((await claim()).status).toBe(204);
    setTime("2026-12-19T12:01:00.000Z");
    await expectJson(harness("/status", { body: { state: "running", since: "2026-12-19T12:00:30.000Z" } }), 200);
    const log = await runLog();
    expect(log.totals).toMatchObject({ unplugged_ms: 30_000, stops: 1 });
});

test("rejects a waiting status without a code, and a running status with since in the future", async () => {
    await expectJson(harness("/status", { body: { state: "waiting" } }), 400);
    expect((await status()).harness.state).toBe("unknown");
    setTime("2026-12-19T12:00:00.000Z");
    await expectJson(harness("/status", { body: { state: "running", since: "2026-12-19T12:05:00.000Z" } }), 400);
    await expectJson(harness("/status", { body: { state: "waiting", code: "nope" } }), 400);
});

test("status reports unknown before any harness call, then idle, working and waiting", async () => {
    expect((await status()).harness).toEqual({ state: "unknown", code: null, resume_at: null, since: null, last_seen_at: null });
    setTime("2026-12-19T12:00:00.000Z");
    const card = await buildCard("Working");
    const picked = await expectJson(claim(), 200);
    expect(await status()).toMatchObject({
        harness: { state: "working" },
        working: { task_id: card.id, title: "Working", column: "build", tirion: false, project_id: "todo-app" },
    });
    await expectJson(result(picked, "paused"), 200);
    expect((await status()).harness.state).toBe("idle");
    expect(await status()).toMatchObject({ usage: { day: "2026-12-19", used: 1, limit: 10 }, waiting_todo: 0 });
});

test("a card whose lease is in progress is still the next card on the status when it is queued in Build", async () => {
    const card = await buildCard("Next up");
    expect((await status()).next).toEqual({ task_id: card.id, title: "Next up", project_id: "todo-app", project_name: "Todo app", module_title: null });
    expect((await taskOf(card.id)).task.run_status).toBe("queued");
});

// Two running-project setups for the next card: module subtasks in To Do, and one subtask moved to Build and claimed.
async function shelfwiseModules(modules) {
    await project("shelfwise");
    await running("shelfwise");
    const created = [];
    for (const body of modules) created.push(await moduleOf("shelfwise", body));
    return created;
}

test("with subtask 1 of a module working, the next card is subtask 2 of that module", async () => {
    const [products] = await shelfwiseModules([{ key: "products", title: "Products", tasks: [subtask("p1"), subtask("p2")] }]);
    expect((await status()).next).toMatchObject({ task_id: products.tasks[0].id, title: "Subtask p1" });
    await expectJson(move(products.tasks[0].id, "build"), 200);
    await expectJson(claimIn(["shelfwise"]), 200);
    expect(await status()).toMatchObject({
        working: { task_id: products.tasks[0].id },
        next: { task_id: products.tasks[1].id, title: "Subtask p2", project_id: "shelfwise", module_title: "Products" },
    });
});

test("with the last subtask of module A working, a module that depends on A is the next card", async () => {
    const [alpha, beta] = await shelfwiseModules([
        { key: "alpha", title: "Alpha", tasks: [subtask("a1")] },
        { key: "beta", title: "Beta", depends_on: ["alpha"], tasks: [subtask("b1")] },
    ]);
    await expectJson(move(alpha.tasks[0].id, "build"), 200);
    expect((await status()).next).toMatchObject({ task_id: alpha.tasks[0].id });
    await expectJson(claimIn(["shelfwise"]), 200);
    expect(await status()).toMatchObject({
        working: { task_id: alpha.tasks[0].id },
        next: { task_id: beta.tasks[0].id, title: "Subtask b1", module_title: "Beta" },
    });
});

test("with no lease, the next card is the first To Do subtask, and a claim still returns only the queued card", async () => {
    const [products] = await shelfwiseModules([{ key: "products", title: "Products", tasks: [subtask("p1"), subtask("p2")] }]);
    expect((await status()).next).toMatchObject({ task_id: products.tasks[0].id, title: "Subtask p1" });
    await expectJson(move(products.tasks[0].id, "build"), 200);
    expect((await status()).working).toBeNull();
    const picked = await expectJson(claimIn(["shelfwise"]), 200);
    expect(picked.task.id).toBe(products.tasks[0].id);
    expect((await claimIn(["shelfwise"])).status).toBe(204);
});
