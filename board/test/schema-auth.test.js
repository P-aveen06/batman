import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { call, create, expectJson, harness, project, useBoard } from "./support.js";

useBoard();

test("migration 0004 seeds the existing todo app as paused and gives cards its project", async () => {
    const projects = await expectJson(call("/projects"), 200);
    expect(projects).toEqual([expect.objectContaining({
        id: "todo-app", name: "Todo app", repo: "P-aveen06/nightshift-todo-app", state: "paused",
        state_changed_at: null, sonar_project_key: "P-aveen06_nightshift-todo-app",
        gates: { integration: null, main: null },
        counts: {
            modules: 0, modules_done: 0, tasks: 0, merged: 0, todo: 0, active: 0, needs_you: 0, open: 0, autopilot: 0,
        },
    })]);
    const card = await create("Loose card");
    expect(card).toMatchObject({ project_id: "todo-app", module_id: null, key: null, type: null, blocker: null,
        acceptance_criteria: [], out_of_scope: "", wait_code: null, resume_at: null, last_gate: null,
        stage_entered_at: null, merged_at: null, retry_notes: null });
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks_active'").all();
    expect(results).toHaveLength(1);
});

test("writes need the board key: missing is 401, unset is 503, reads stay open, harness token is refused", async () => {
    const body = { title: "Keyed" };
    expect(await expectJson(call("/tasks", { method: "POST", body, auth: false }), 401))
        .toEqual({ error: "A board key is needed to make changes" });
    await expectJson(call("/tasks", { method: "POST", body, auth: "wrong" }), 401);
    await expectJson(call("/tasks", { method: "POST", body, auth: true }), 401);
    expect(await expectJson(call("/tasks", { method: "POST", body, overrides: { BOARD_API_KEY: undefined } }), 503))
        .toEqual({ error: "BOARD_API_KEY is not set" });
    await expectJson(call("/tasks"), 200);
    await expectJson(call("/projects"), 200);
    await expectJson(call("/tasks", { method: "POST", body, auth: "test-only-board-key" }), 201);
});

test("creates a project once, repeats return it, and PATCH switches its state with a timestamp", async () => {
    const created = await project("shelfwise", { description: "Shop stock", sonar_project_key: "acme_shelfwise" });
    expect(created).toMatchObject({ id: "shelfwise", state: "paused", base_branch: "main",
        integration_branch: "agent/integration", description: "Shop stock", state_changed_at: null });
    const again = await expectJson(call("/projects", { method: "POST", body: { id: "shelfwise", name: "Other", repo: "acme/other" } }), 200);
    expect(again).toEqual(created);
    const switched = await expectJson(call("/projects/shelfwise", { method: "PATCH", body: { state: "running" } }), 200);
    expect(switched.state).toBe("running");
    expect(switched.state_changed_at).toEqual(expect.any(String));
    await expectJson(call("/projects", { method: "POST", body: { id: "Bad Id", name: "x", repo: "acme/x" } }), 400);
    await expectJson(call("/projects", { method: "POST", body: { id: "ok", name: "x", repo: "not-a-repo" } }), 400);
    await expectJson(call("/projects/missing", { method: "PATCH", body: { state: "running" } }), 404);
    await expectJson(call("/projects/shelfwise", { method: "PATCH", body: { state: "stopped" } }), 400);
});

test("the harness token does not authorize board writes", async () => {
    await expectJson(harness("/projects/todo-app/gate", {
        body: { target: "integration", status: "passed", checked_at: "2026-12-19T12:00:00Z" },
    }), 200);
    await expectJson(call("/projects/todo-app/gate", { method: "POST", auth: true, body: {} }), 401);
    expect((await expectJson(call("/projects"), 200))[0].gates.integration).toMatchObject({ status: "passed" });
});
