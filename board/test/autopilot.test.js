import { expect, test } from "vitest";
import {
    call, claimIn, create, expectJson, mergeCard, moduleOf, move, project, result, running, subtask, taskOf,
    useBoard,
} from "./support.js";

useBoard();

const autopilotOf = (projectId, body, auth) => call(`/projects/${projectId}/autopilot`, { method: "POST", body, auth });
const setAutopilot = (projectId, body) => expectJson(autopilotOf(projectId, body), 200);
const eventsOf = async (id) => (await expectJson(call(`/tasks/${id}/events`), 200)).filter(({ kind }) => kind === "autopilot");
const claimed = (projects) => expectJson(claimIn(projects), 200);
const noCard = async (projects) => expect((await claimIn(projects)).status).toBe(204);

async function shelfwise() {
    await project("shelfwise");
    await running("shelfwise");
}

test("turning autopilot on for a whole project covers every open card and the module flags", async () => {
    await shelfwise();
    const a = await create("Loose a", { project_id: "shelfwise" });
    const b = await create("Loose b", { project_id: "shelfwise" });
    await moduleOf("shelfwise", { key: "shop", title: "Shop", autopilot: false, tasks: [subtask("s1"), subtask("s2")] });
    const body = await setAutopilot("shelfwise", { autopilot: true });
    expect(body).toEqual({ changed: 4 });
    expect((await taskOf(a.id)).task.autopilot).toBe(true);
    expect((await taskOf(b.id)).task.autopilot).toBe(true);
    const modules = await expectJson(call("/projects/shelfwise/modules"), 200);
    expect(modules[0].autopilot).toBe(true);
    expect(await setAutopilot("shelfwise", { autopilot: true })).toEqual({ changed: 0 });
    await setAutopilot("shelfwise", { autopilot: false });
    expect((await taskOf(a.id)).task.autopilot).toBe(false);
    expect((await expectJson(call("/projects/shelfwise/modules"), 200))[0].autopilot).toBe(false);
});

test("a selection changes only the listed open cards", async () => {
    await shelfwise();
    const a = await create("Loose a", { project_id: "shelfwise" });
    const b = await create("Loose b", { project_id: "shelfwise" });
    expect(await setAutopilot("shelfwise", { autopilot: true, task_ids: [a.id] })).toEqual({ changed: 1 });
    expect((await taskOf(a.id)).task.autopilot).toBe(true);
    expect((await taskOf(b.id)).task.autopilot).toBe(false);
});

test("an id that is not a card of this project is refused and nothing changes", async () => {
    await shelfwise();
    await project("bravo");
    const mine = await create("Mine", { project_id: "shelfwise" });
    const other = await create("Other", { project_id: "bravo" });
    const response = await autopilotOf("shelfwise", { autopilot: true, task_ids: [mine.id, other.id] });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Unknown subtask" });
    expect((await taskOf(mine.id)).task.autopilot).toBe(false);
    expect((await taskOf(other.id)).task.autopilot).toBe(false);
});

test("another project is untouched by a whole-project change", async () => {
    await shelfwise();
    await project("bravo");
    await running("bravo");
    const other = await create("Other", { project_id: "bravo" });
    await setAutopilot("shelfwise", { autopilot: true });
    expect((await taskOf(other.id)).task.autopilot).toBe(false);
});

test("merged cards are left alone", async () => {
    await shelfwise();
    const card = await create("Ship me", { project_id: "shelfwise", autopilot: true });
    await mergeCard(await claimed(["shelfwise"]));
    expect((await taskOf(card.id)).task.merged_at).not.toBeNull();
    expect(await setAutopilot("shelfwise", { autopilot: false })).toEqual({ changed: 0 });
    expect((await taskOf(card.id)).task.autopilot).toBe(true);
});

test("counts report open cards and the ones with autopilot on, in the list and on the project", async () => {
    await shelfwise();
    const a = await create("Loose a", { project_id: "shelfwise" });
    await create("Loose b", { project_id: "shelfwise", autopilot: true });
    await setAutopilot("shelfwise", { autopilot: true, task_ids: [a.id] });
    const list = await expectJson(call("/projects"), 200);
    const single = await expectJson(call("/projects/shelfwise", { method: "PATCH", body: { description: "Demo" } }), 200);
    expect(list.find(({ id }) => id === "shelfwise").counts).toMatchObject({ open: 2, autopilot: 2 });
    expect(single.counts).toMatchObject({ open: 2, autopilot: 2 });
});

test("an event is logged once per card that really changed", async () => {
    await shelfwise();
    const a = await create("Loose a", { project_id: "shelfwise" });
    const b = await create("Loose b", { project_id: "shelfwise" });
    await setAutopilot("shelfwise", { autopilot: true, task_ids: [a.id] });
    await setAutopilot("shelfwise", { autopilot: true, task_ids: [a.id, b.id] });
    expect((await eventsOf(a.id)).map(({ summary }) => summary)).toEqual(["Autopilot turned on"]);
    expect((await eventsOf(b.id)).map(({ summary }) => summary)).toEqual(["Autopilot turned on"]);
    await setAutopilot("shelfwise", { autopilot: false, task_ids: [a.id] });
    expect((await eventsOf(a.id)).map(({ summary }) => summary)).toEqual(["Autopilot turned off", "Autopilot turned on"]);
    expect((await eventsOf(b.id))).toHaveLength(1);
});

test("a finished build card continues to validation when autopilot is turned on", async () => {
    await shelfwise();
    const card = await create("Finish me", { project_id: "shelfwise" });
    await move(card.id, "build");
    await expectJson(result(await claimed(["shelfwise"]), "done"), 200);
    expect(await taskOf(card.id)).toMatchObject({ task: { column: "build", run_status: "done" } });
    expect(await setAutopilot("shelfwise", { autopilot: true, task_ids: [card.id] })).toEqual({ changed: 1 });
    const after = (await taskOf(card.id)).task;
    expect(after).toMatchObject({ column: "validation", run_status: "queued", autopilot: true });
    const moved = (await expectJson(call(`/tasks/${card.id}/events`), 200)).find(({ kind }) => kind === "moved" && after.column === "validation");
    expect(moved.summary).toBe("Autopilot moved it from Build to Code Validation");
});

test("turning autopilot off while a job runs lets it finish and then it waits", async () => {
    await shelfwise();
    const card = await create("Running one", { project_id: "shelfwise", autopilot: true });
    const job = await claimed(["shelfwise"]);
    expect(job.task.id).toBe(card.id);
    expect(await setAutopilot("shelfwise", { autopilot: false, task_ids: [card.id] })).toEqual({ changed: 1 });
    await expectJson(result(job, "done"), 200);
    expect((await taskOf(card.id)).task).toMatchObject({ column: "build", run_status: "done", autopilot: false });
    await noCard(["shelfwise"]);
});

test("the card PATCH uses the same path for an open card and saves other fields", async () => {
    await shelfwise();
    const card = await create("Patch me", { project_id: "shelfwise" });
    const patched = await expectJson(call(`/tasks/${card.id}`, { method: "PATCH", body: { autopilot: true, title: "Renamed" } }), 200);
    expect(patched).toMatchObject({ autopilot: true, title: "Renamed" });
    expect(await eventsOf(card.id)).toHaveLength(1);
});

test("the card PATCH on a merged card only saves the value", async () => {
    await shelfwise();
    const card = await create("Merged", { project_id: "shelfwise", autopilot: true });
    await mergeCard(await claimed(["shelfwise"]));
    const patched = await expectJson(call(`/tasks/${card.id}`, { method: "PATCH", body: { autopilot: false } }), 200);
    expect(patched).toMatchObject({ autopilot: false, merged_at: expect.any(String) });
    expect(await eventsOf(card.id)).toHaveLength(0);
});

test("a missing or wrong board key is refused", async () => {
    await shelfwise();
    expect((await autopilotOf("shelfwise", { autopilot: true }, null)).status).toBe(401);
    expect((await autopilotOf("shelfwise", { autopilot: true }, "wrong")).status).toBe(401);
});

test("invalid bodies are refused with 400", async () => {
    await shelfwise();
    const card = await create("Loose", { project_id: "shelfwise" });
    const invalid = [
        {}, { autopilot: "yes" }, { autopilot: null }, { autopilot: true, task_ids: [] },
        { autopilot: true, task_ids: "all" }, { autopilot: true, task_ids: [card.id, card.id] },
        { autopilot: true, task_ids: [""] }, { autopilot: true, task_ids: Array.from({ length: 501 }, (_, i) => `t${i}`) },
    ];
    for (const body of invalid) {
        expect((await autopilotOf("shelfwise", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await autopilotOf("missing", { autopilot: true })).status).toBe(404);
    expect((await taskOf(card.id)).task.autopilot).toBe(false);
});

test("a card created in To Do with autopilot on is claimed as a Build job without anyone moving it", async () => {
    await shelfwise();
    const card = await create("Todo pickup", { project_id: "shelfwise", autopilot: true });
    const picked = await claimed(["shelfwise"]);
    expect(picked.task).toMatchObject({ id: card.id, column: "build", run_status: "running" });
    expect(picked.lease.job).toBe("build");
});

test("a card created in To Do with autopilot off is not claimed until it is turned on", async () => {
    await shelfwise();
    const card = await create("Manual", { project_id: "shelfwise" });
    await noCard(["shelfwise"]);
    await setAutopilot("shelfwise", { autopilot: true, task_ids: [card.id] });
    const picked = await claimed(["shelfwise"]);
    expect(picked.task.id).toBe(card.id);
    expect(picked.task.column).toBe("build");
});
