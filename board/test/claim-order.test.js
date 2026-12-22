import { expect, test } from "vitest";
import {
    call, claim, claimIn, create, expectJson, harness, mergeCard, moduleOf, move, project, result, running, setTime,
    subtask, taskOf, useBoard, usageOf,
} from "./support.js";

useBoard();

const claimed = (projects) => expectJson(claimIn(projects), 200);
const noCard = async (projects) => expect((await claimIn(projects)).status).toBe(204);

test("a claim without projects only ever returns todo-app cards", async () => {
    await project("shelfwise");
    await running("shelfwise");
    const card = await create("Shelf card", { project_id: "shelfwise", autopilot: true });
    expect((await claim()).status).toBe(204);
    const picked = await expectJson(claimIn(["shelfwise"]), 200);
    expect(picked.task.id).toBe(card.id);
    expect(picked.project).toEqual({ id: "shelfwise", name: "shelfwise", repo: "acme/shelfwise",
        base_branch: "main", integration_branch: "agent/integration", sonar_project_key: null });
    expect(picked.module).toBeNull();
});

test("projects must be a list of one to fifty non-blank ids", async () => {
    for (const projects of [[], [" "], "todo-app", [1], null]) {
        await expectJson(claimIn(projects), 400);
    }
    expect((await claim()).status).toBe(204);
});

test("loose cards go before module subtasks, and a subtask waits for the one before it", async () => {
    await project("shelfwise");
    await running("shelfwise");
    await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("p1"), subtask("p2")] });
    const loose = await create("Loose first", { project_id: "shelfwise", autopilot: true });
    const first = await claimed(["shelfwise"]);
    expect(first.task.id).toBe(loose.id);
    await mergeCard(first);
    const next = await claimed(["shelfwise"]);
    expect(next.task.title).toBe("Subtask p1");
    expect(next.module).toMatchObject({ key: "products", tasks: [
        { title: "Subtask p1", state: "open" }, { title: "Subtask p2", state: "open" },
    ] });
    await noCard(["shelfwise"]);
});

test("a module waits for the modules it depends on, and a stuck subtask holds only its module and dependents", async () => {
    await project("shelfwise");
    await running("shelfwise");
    await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("p1")] });
    await moduleOf("shelfwise", { key: "stock", title: "Stock", depends_on: ["products"], tasks: [subtask("s1")] });
    await moduleOf("shelfwise", { key: "suppliers", title: "Suppliers", tasks: [subtask("u1")] });
    const p1 = await claimed(["shelfwise"]);
    expect(p1.task.title).toBe("Subtask p1");
    await expectJson(result(p1, "failed", { remarks: "Needs a person" }), 200);
    const u1 = await claimed(["shelfwise"]);
    expect(u1.task.title).toBe("Subtask u1");
    await mergeCard(u1);
    await noCard(["shelfwise"]);
    const modules = await expectJson(call("/projects/shelfwise/modules"), 200);
    expect(modules.map(({ key, status }) => [key, status])).toEqual([
        ["products", "needs_you"], ["stock", "waiting"], ["suppliers", "done"],
    ]);
});

test("the next module is picked once the dependency is merged", async () => {
    await project("shelfwise");
    await running("shelfwise");
    await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("p1")] });
    await moduleOf("shelfwise", { key: "stock", title: "Stock", depends_on: ["products"], tasks: [subtask("s1")] });
    await mergeCard(await claimed(["shelfwise"]));
    expect((await claimed(["shelfwise"])).task.title).toBe("Subtask s1");
});

test("with two running projects the one that started a card longest ago goes first", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    await project("alpha");
    await project("beta");
    await running("alpha");
    await running("beta");
    await create("Alpha one", { project_id: "alpha", autopilot: true });
    await create("Alpha two", { project_id: "alpha", autopilot: true });
    await create("Beta one", { project_id: "beta", autopilot: true });
    setTime("2026-12-19T12:01:00.000Z");
    const first = await claimed(["alpha", "beta"]);
    expect(first.task.title).toBe("Alpha one");
    await mergeCard(first, ["alpha", "beta"]);
    setTime("2026-12-19T12:02:00.000Z");
    expect((await claimed(["alpha", "beta"])).task.title).toBe("Beta one");
});

test("a paused project starts nothing, but its queued and running cards are still claimed", async () => {
    await project("shelfwise");
    await create("Todo waits", { project_id: "shelfwise", autopilot: true });
    await noCard(["shelfwise"]);
    const queued = await create("Already queued", { project_id: "shelfwise" });
    await expectJson(move(queued.id, "build"), 200);
    const picked = await claimed(["shelfwise"]);
    expect(picked.task.title).toBe("Already queued");
});

test("with a second running project holding a retry, a queued build card and todo cards, a claim without projects never returns one", async () => {
    await project("shelfwise");
    await running("shelfwise");
    const retry = await create("Retry", { project_id: "shelfwise", autopilot: true });
    await expectJson(move(retry.id, "build"), 200);
    await expectJson(result(await claimed(["shelfwise"]), "done"), 200);
    await expectJson(result(await claimed(["shelfwise"]), "red"), 200);
    const queuedBuild = await create("Queued", { project_id: "shelfwise" });
    await expectJson(move(queuedBuild.id, "build"), 200);
    await create("Todo", { project_id: "shelfwise", autopilot: true });
    expect((await taskOf(retry.id)).task).toMatchObject({ attempt: 2, run_status: "queued" });
    expect((await claim()).status).toBe(204);
    expect((await claimIn(["shelfwise"])).status).toBe(200);
});

test("the serial rule holds per project: another project's card is not held back", async () => {
    await project("alpha");
    await project("beta");
    await running("alpha");
    await running("beta");
    const a = await create("Alpha build", { project_id: "alpha", autopilot: true });
    const b = await create("Beta build", { project_id: "beta", autopilot: true });
    await expectJson(move(a.id, "build"), 200);
    await expectJson(move(b.id, "build"), 200);
    await expectJson(claimIn(["alpha"]), 200);
    expect((await claimIn(["alpha"])).status).toBe(204);
    expect((await claimIn(["beta", "alpha"])).status).toBe(200);
});

test("a queued card with a future resume_at is skipped and holds back fresh cards of its project", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    await project("shelfwise");
    await running("shelfwise");
    await create("Fresh", { project_id: "shelfwise", autopilot: true });
    const waiting = await create("Waiting", { project_id: "shelfwise", autopilot: true });
    await expectJson(move(waiting.id, "build"), 200);
    const picked = await claimed(["shelfwise"]);
    expect(picked.task.title).toBe("Waiting");
    await expectJson(result(picked, "waiting", { wait: { code: "usage_limit", resume_at: "2026-12-19T13:00:00.000Z" } }), 200);
    await noCard(["shelfwise"]);
    setTime("2026-12-19T13:00:00.000Z");
    expect((await claimed(["shelfwise"])).task.title).toBe("Waiting");
});

test("a waiting result keeps the attempt, charges no run and is not a needs-you card", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const card = await create("Usage limit", { autopilot: true });
    await expectJson(move(card.id, "build"), 200);
    const picked = await claimed(["todo-app"]);
    const body = await expectJson(result(picked, "waiting", { wait: { code: "service_down", resume_at: "2026-12-19T12:30:00.000Z" } }), 200);
    expect(body).toMatchObject({ kind: "waiting" });
    expect(await taskOf(card.id)).toMatchObject({ task: {
        column: "build", run_status: "queued", attempt: 1, wait_code: "service_down", resume_at: "2026-12-19T12:30:00.000Z",
        blocker: null,
    } });
    expect((await expectJson(call("/usage"), 200)).used).toBe(1);
});

test("the daily limit stops To Do pickup but not a retry", async () => {
    await running("todo-app");
    const overrides = { RUN_LIMIT_PER_DAY: "1" };
    const limited = (projects) => harness("/claim", { body: { holder: "runner", projects }, overrides });
    const first = await create("First", { autopilot: true });
    const second = await create("Second", { autopilot: true });
    const picked = await expectJson(limited(["todo-app"]), 200);
    expect(picked.task.id).toBe(first.id);
    await expectJson(result(picked, "done"), 200);
    await expectJson(result(await expectJson(limited(["todo-app"]), 200), "red"), 200);
    const retry = await expectJson(limited(["todo-app"]), 200);
    expect(retry.task).toMatchObject({ id: first.id, attempt: 2 });
    await expectJson(result(retry, "done"), 200);
    await expectJson(result(await expectJson(limited(["todo-app"]), 200), "done"), 200);
    const ship = await expectJson(limited(["todo-app"]), 200);
    await expectJson(result(ship, "done", { pr_url: "https://example.test/pull/2", pr_number: 2 }), 200);
    expect((await limited(["todo-app"])).status).toBe(204);
    expect((await taskOf(second.id)).task.column).toBe("todo");
    expect((await usageOf()).used).toBe(1);
});

test("parallel claims start one card", async () => {
    const card = await create("Race", { autopilot: true });
    await expectJson(move(card.id, "build"), 200);
    const [a, b] = await Promise.all([claimIn(["todo-app"]), claimIn(["todo-app"], "second")]);
    expect([a.status, b.status].sort()).toEqual([200, 204]);
});

