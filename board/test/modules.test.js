import { expect, test } from "vitest";
import { call, create, expectJson, moduleOf, project, running, subtask, taskOf, useBoard } from "./support.js";

useBoard();

const modulesOf = (id) => expectJson(call(`/projects/${id}/modules`), 200);

test("creates a module with its subtasks in order, all or nothing", async () => {
    await project("shelfwise");
    const bad = { key: "products", title: "Products", tasks: [subtask("one"), { key: "two", title: " " }] };
    await expectJson(call("/projects/shelfwise/modules", { method: "POST", body: bad }), 400);
    expect(await modulesOf("shelfwise")).toEqual([]);
    expect((await expectJson(call("/tasks"), 200)).todo).toEqual([]);

    const module = await moduleOf("shelfwise", {
        key: "products", title: "Products", goal: "Keep a list", acceptance_criteria: ["Add a product", " Edit it "],
        tasks: [subtask("one", { acceptance_criteria: ["It saves"] }), subtask("two", { type: "bug" })],
    });
    expect(module).toMatchObject({
        key: "products", status: "todo", merged: 0, total: 2, autopilot: true, depends_on: [], waiting_for: [],
        acceptance_criteria: [{ id: "AC1", text: "Add a product" }, { id: "AC2", text: "Edit it" }],
    });
    expect(module.tasks.map(({ key, module_position, autopilot, column }) => [key, module_position, autopilot, column]))
        .toEqual([["one", 1, true, "todo"], ["two", 2, true, "todo"]]);
    expect(module.tasks[0].acceptance_criteria).toEqual([{ id: "AC1", text: "It saves" }]);
    expect(module.tasks[1].type).toBe("bug");
    const events = await expectJson(call(`/tasks/${module.tasks[0].id}/events`), 200);
    expect(events[0]).toMatchObject({ kind: "created", actor: "paveen" });
});

test("a repeated module key returns the existing module and changes nothing", async () => {
    await project("shelfwise");
    const first = await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("one")] });
    const again = await expectJson(call("/projects/shelfwise/modules", {
        method: "POST", body: { key: "products", title: "Renamed", tasks: [subtask("two")] },
    }), 200);
    expect(again).toEqual(first);
    expect((await modulesOf("shelfwise")).map(({ title }) => title)).toEqual(["Products"]);
});

test("refuses unknown dependencies, self references and cycles, naming the key", async () => {
    await project("shelfwise");
    await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("p1")] });
    const post = (body) => call("/projects/shelfwise/modules", { method: "POST", body });
    expect(await expectJson(post({ key: "stock", title: "Stock", depends_on: ["ghost"], tasks: [subtask("s1")] }), 400))
        .toEqual({ error: "Unknown depends_on key ghost" });
    expect(await expectJson(post({ key: "stock", title: "Stock", depends_on: ["stock"], tasks: [subtask("s1")] }), 400))
        .toEqual({ error: "depends_on cannot include stock" });
    const stock = await moduleOf("shelfwise", { key: "stock", title: "Stock", depends_on: ["products"], tasks: [subtask("s1")] });
    const cycle = await expectJson(call(`/modules/${(await modulesOf("shelfwise"))[0].id}`, {
        method: "PATCH", body: { depends_on: ["stock"] },
    }), 400);
    expect(cycle.error).toContain("products");
    expect(stock.waiting_for).toEqual([{ key: "products", title: "Products" }]);
});

test("adds subtasks to the end of a module and PATCH applies autopilot to subtasks still in To Do", async () => {
    await project("shelfwise");
    const module = await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("one")] });
    const added = await expectJson(call(`/modules/${module.id}/tasks`, {
        method: "POST", body: { tasks: [subtask("two")] },
    }), 201);
    expect(added.tasks.map(({ module_position }) => module_position)).toEqual([1, 2]);
    const patched = await expectJson(call(`/modules/${module.id}`, { method: "PATCH", body: { autopilot: false, goal: "Goal" } }), 200);
    expect(patched).toMatchObject({ autopilot: false, goal: "Goal" });
    expect(patched.tasks.every(({ autopilot }) => autopilot === false)).toBe(true);
});

test("a subtask key already used in the project is refused with 409", async () => {
    await project("shelfwise");
    await create("Loose", { project_id: "shelfwise", key: "taken" });
    await expectJson(call("/projects/shelfwise/modules", {
        method: "POST", body: { key: "products", title: "Products", tasks: [subtask("taken")] },
    }), 409);
    expect(await modulesOf("shelfwise")).toEqual([]);
});

test("the task detail shows the project, module and what the card blocks", async () => {
    await project("shelfwise");
    await running("shelfwise");
    await moduleOf("shelfwise", { key: "products", title: "Products", tasks: [subtask("p1"), subtask("p2")] });
    await moduleOf("shelfwise", { key: "stock", title: "Stock", depends_on: ["products"], tasks: [subtask("s1")] });
    const [first] = (await modulesOf("shelfwise"))[0].tasks;
    const detail = await expectJson(call(`/tasks/${first.id}`), 200);
    expect(detail).toMatchObject({
        project: { id: "shelfwise", name: "shelfwise", repo: "acme/shelfwise" },
        module: { key: "products", title: "Products", total: 2 },
        blocks: { subtasks: 1, modules: [{ key: "stock", title: "Stock" }] },
        spans: [], sessions: [],
    });
    expect((await taskOf(first.id)).task.id).toBe(first.id);
});
