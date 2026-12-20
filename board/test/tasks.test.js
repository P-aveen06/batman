import { expect, test } from "vitest";
import { call, claim, create, expectJson, move, result, setTime, useBoard } from "./support.js";

useBoard();

const findTasks = () => expectJson(call("/tasks"), 200);
const usage = () => expectJson(call("/usage"), 200);
const listIds = (tasks) => tasks.map(({ id, position }) => [id, position]);

test("creates, patches, and lists cards with dense positions in both reorder directions", async () => {
    const first = await create("First", { description: "Details", autopilot: true });
    const second = await create("Second");
    const third = await create("Third");
    expect(first).toMatchObject({
        column: "todo", position: 1, autopilot: true, run_status: "idle", attempt: 0, retry_limit: 3, run_number: 1,
    });
    expect(second).toMatchObject({ position: 2, description: "", autopilot: false, acceptance_checks: [] });
    expect(await findTasks()).toEqual({
        todo: [first, second, third].map((task) => ({ ...task, last_gate: null, stalled: false, stalled_since: null })),
        build: [], validation: [], in_pr: [], on_hold: [],
    });

    const patched = await expectJson(call(`/tasks/${first.id}`, {
        method: "PATCH", body: { title: "Edited", description: "", autopilot: false, acceptance_checks: ["Tests pass"] },
    }), 200);
    expect(patched).toMatchObject({ title: "Edited", description: "", autopilot: false, acceptance_checks: ["Tests pass"] });
    await expectJson(move(first.id, "todo", 99), 200);
    expect(listIds((await findTasks()).todo)).toEqual([[second.id, 1], [third.id, 2], [first.id, 3]]);
    await expectJson(move(first.id, "todo", 1), 200);
    expect(listIds((await findTasks()).todo)).toEqual([[first.id, 1], [second.id, 2], [third.id, 3]]);

    await expectJson(move(second.id, "build"), 200);
    await expectJson(move(third.id, "build", 1), 200);
    const columns = await findTasks();
    expect(listIds(columns.todo)).toEqual([[first.id, 1]]);
    expect(listIds(columns.build)).toEqual([[third.id, 1], [second.id, 2]]);
});

test("starts the first Build at attempt one and records a move with column titles", async () => {
    const task = await create("Start work");
    expect(await expectJson(move(task.id, "build"), 200)).toMatchObject({ column: "build", attempt: 1 });
    const [entry] = await expectJson(call(`/tasks/${task.id}/events`), 200);
    expect(entry).toMatchObject({
        kind: "moved", summary: "Moved from To Do to Build", details: { from: "todo", to: "build" },
    });
});

test("refuses moves that skip stages or leave a job before it is done", async () => {
    const task = await create("Not ready");
    expect(await expectJson(move(task.id, "validation"), 409)).toEqual({ error: "Cannot move from To Do to Code Validation" });
    await expectJson(move(task.id, "build"), 200);
    expect(await expectJson(move(task.id, "validation"), 409)).toEqual({ error: "Build job is not done" });
    expect(await expectJson(move(task.id, "in_pr"), 409)).toEqual({ error: "Cannot move from Build to In PR" });
});

test("charges only manual entries to Build and enforces quota atomically at midnight IST", async () => {
    setTime("2026-12-19T18:29:59.000Z");
    for (let i = 0; i < 9; i++) {
        const task = await create(`Backlog ${i}`);
        await expectJson(move(task.id, "build"), 200);
    }
    expect(await usage()).toEqual({ day: "2026-12-19", used: 9, limit: 10 });
    const a = await create("A");
    const b = await create("B");
    const responses = await Promise.all([move(a.id, "build"), move(b.id, "build")]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 429]);
    const refused = responses.find(({ status }) => status === 429);
    expect(await refused.json()).toEqual({ error: "10 of 10 runs used today" });
    const winner = await responses.find(({ status }) => status === 200).json();
    await expectJson(move(winner.id, "on_hold"), 200);
    await expectJson(move(winner.id, "build"), 429);
    expect(await usage()).toEqual({ day: "2026-12-19", used: 10, limit: 10 });

    setTime("2026-12-19T18:30:00.000Z");
    expect(await usage()).toEqual({ day: "2026-12-20", used: 0, limit: 10 });
    const resumed = await expectJson(move(winner.id, "build", 1), 200);
    expect(resumed).toMatchObject({ column: "build", position: 1, run_status: "queued", held_from: null });
    expect((await usage()).used).toBe(1);
});

test("records a created event when a card is posted", async () => {
    const task = await create("New timeline");
    const timeline = await expectJson(call(`/tasks/${task.id}/events`), 200);
    expect(timeline).toMatchObject([{
        task_id: task.id, at: task.created_at, actor: "paveen", kind: "created", summary: "Created card",
    }]);
});

test("returns newest events first, including comments and holds", async () => {
    const task = await create("Event history");
    await expectJson(move(task.id, "on_hold"), 200);
    expect(await expectJson(move(task.id, "todo"), 200)).toMatchObject({ attempt: 0, run_status: "idle", run_number: 2 });
    const text = "A comment\nwith two lines";
    const comment = await expectJson(call(`/tasks/${task.id}/comments`, { method: "POST", body: { text } }), 201);
    expect(comment).toMatchObject({ actor: "paveen", kind: "comment", summary: "A comment with two lines", details: { text } });
    const timeline = await expectJson(call(`/tasks/${task.id}/events`), 200);
    expect(timeline.map(({ kind }) => kind)).toEqual(["comment", "moved", "hold", "created"]);
    expect(timeline[0]).toEqual(comment);
    expect(timeline[1].details).toEqual({ from: "on_hold", to: "todo", run_number_before: 1, run_number: 2 });
});

const retry = (id, body, overrides) => call(`/tasks/${id}/retry`, { method: "POST", body, overrides });

async function useUpTries() {
    const task = await create("Retry limit", { autopilot: true });
    await expectJson(move(task.id, "build"), 200);
    for (let attempt = 1; attempt <= task.retry_limit; attempt++) {
        await expectJson(result(await expectJson(claim(), 200), "done", { branch: "nightshift/old" }), 200);
        await expectJson(result(await expectJson(claim(), 200), "red"), 200);
    }
    return task.id;
}

test("rejects retry if the card is not out of tries on hold", async () => {
    const task = await create("Not out of tries");
    expect(await expectJson(retry(task.id, { notes: "Try this" }), 409))
        .toEqual({ error: "Only cards on hold and out of tries can retry with notes" });
    await expectJson(move(task.id, "on_hold"), 200);
    await expectJson(retry(task.id, { notes: "Try this" }), 409);
});

test("validates retry notes and uses the same daily quota as a Build move", async () => {
    const id = await useUpTries();
    for (const notes of [undefined, "   ", 12, "x".repeat(4001)]) {
        expect(await expectJson(retry(id, { notes }), 400)).toEqual({ error: "Invalid notes" });
    }
    expect(await expectJson(retry(id, { notes: "Try this" }, { RUN_LIMIT_PER_DAY: "1" }), 429))
        .toEqual({ error: "1 of 1 runs used today" });
    expect((await findTasks()).on_hold[0]).toMatchObject({ id, run_status: "needs_you", attempt: 3, retry_limit: 3 });
    expect((await usage()).used).toBe(1);
    const entries = await expectJson(call(`/tasks/${id}/events`), 200);
    expect(entries.some(({ kind }) => kind === "retry_with_notes")).toBe(false);
});

test("queues one extra try at the bottom of Build, keeping the branch and logging trimmed notes", async () => {
    const id = await useUpTries();
    const queued = await create("Already queued");
    await expectJson(move(queued.id, "build"), 200);
    const notes = "Use the old branch\nand fix the test";
    expect(await expectJson(retry(id, { notes: `  ${notes}\n` }), 200)).toMatchObject({
        id, column: "build", position: 2, run_status: "queued", attempt: 4, retry_limit: 4,
        held_from: null, branch: "nightshift/old", run_number: 1,
    });
    expect(listIds((await findTasks()).build)).toEqual([[queued.id, 1], [id, 2]]);
    expect((await usage()).used).toBe(3);
    const [entry] = await expectJson(call(`/tasks/${id}/events`), 200);
    expect(entry).toMatchObject({
        actor: "paveen", kind: "retry_with_notes", summary: "Retry with my notes (attempt 4 of 4)", details: { notes },
    });
    await expectJson(retry(id, { notes }), 409);
    expect(await expectJson(move(id, "todo"), 200)).toMatchObject({ attempt: 0, run_number: 2 });
    expect(await expectJson(move(id, "todo"), 200)).toMatchObject({ run_number: 2 });
});

test.each([undefined, "", "0", "-1", "1.5", " 10 ", "Infinity", "9999999999999999999", 10])(
    "fails before routing when RUN_LIMIT_PER_DAY is %s", async (value) => {
        const overrides = { RUN_LIMIT_PER_DAY: value };
        for (const path of ["/tasks", "/harness/claim", "/no-such-route"]) {
            expect(await expectJson(call(path, { overrides }), 500)).toEqual({ error: "RUN_LIMIT_PER_DAY is not set" });
        }
    },
);

test("returns JSON errors for malformed requests and missing cards", async () => {
    for (const raw of ["{", "null", "[]", "42"]) {
        await expectJson(call("/tasks", { method: "POST", raw }), 400);
    }
    for (const body of [{}, { title: " " }, { title: "Task", autopilot: 1 }]) {
        await expectJson(call("/tasks", { method: "POST", body }), 400);
    }
    await expectJson(move("missing", "build", 1.5), 400);
    await expectJson(move("missing", "unknown"), 400);
    await expectJson(move("missing", "build"), 404);
    await expectJson(call("/tasks/missing", { method: "PATCH", body: { title: "Missing" } }), 404);
    await expectJson(call("/tasks/missing/events"), 404);
    await expectJson(call("/tasks/missing/comments", { method: "POST", body: { text: "Missing" } }), 404);
    expect(await expectJson(call("/missing"), 404)).toEqual({ error: "Not found" });
});
