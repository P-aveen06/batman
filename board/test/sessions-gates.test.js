import { expect, test } from "vitest";
import { call, claim, create, expectJson, harness, move, project, result, setTime, taskOf, useBoard } from "./support.js";

useBoard();

const postSession = (taskId, body) => harness(`/tasks/${taskId}/sessions`, { body });
const start = { session_id: "tirion-1", attempt: 1, purpose: "write", model: "gpt-test", started_at: "2026-12-19T12:00:00Z" };

async function buildClaim(title = "Session card") {
    const card = await create(title, { autopilot: true });
    await expectJson(move(card.id, "build"), 200);
    return { card, claimed: await expectJson(claim(), 200) };
}

test("three session posts fill in the first one, and a later summary keeps the earlier values", async () => {
    const { card } = await buildClaim();
    const opened = await expectJson(postSession(card.id, start), 200);
    expect(opened).toMatchObject({ session_id: "tirion-1", task_id: card.id, task_title: "Session card", project_id: "todo-app",
        started_at: "2026-12-19T12:00:00.000Z", ended_at: null, result: null, tokens: null, actions: null, summary: null });
    setTime("2026-12-19T12:02:00.000Z");
    const ended = await expectJson(postSession(card.id, {
        ...start, ended_at: "2026-12-19T12:02:00Z", result: "completed",
        tokens: { input: 10, cached: 2, output: 5, reasoning: 1 }, estimated_usd: 0.12,
        actions: { read: 3, command: 1, edit: 2, other: 0 }, files_changed: 2,
    }), 200);
    expect(ended).toMatchObject({ result: "completed", ended_at: "2026-12-19T12:02:00.000Z", files_changed: 2,
        tokens: { input: 10, cached: 2, output: 5, reasoning: 1 }, actions: { read: 3, command: 1, edit: 2, other: 0 } });
    const summarised = await expectJson(postSession(card.id, { ...start, summary: "Wrote the parser" }), 200);
    expect(summarised).toMatchObject({ summary: "Wrote the parser", result: "completed", files_changed: 2, model: "gpt-test" });
    const detail = await expectJson(call(`/tasks/${card.id}`), 200);
    expect(detail.sessions).toEqual([summarised]);
});

test("a session still open when its work span closes is interrupted, ending with the span", async () => {
    setTime("2026-12-19T12:00:00.000Z");
    const { card, claimed } = await buildClaim("Interrupted");
    await expectJson(postSession(card.id, { ...start, session_id: "tirion-2", started_at: "2026-12-19T12:00:30Z" }), 200);
    setTime("2026-12-19T12:04:00.000Z");
    await expectJson(result(claimed, "done"), 200);
    const [session] = (await taskOf(card.id)).sessions;
    expect(session).toMatchObject({ session_id: "tirion-2", result: "interrupted", ended_at: "2026-12-19T12:04:00.000Z" });
});

test("a session id that belongs to another task is refused with 409", async () => {
    const { card } = await buildClaim("Owner");
    await expectJson(postSession(card.id, start), 200);
    const other = await create("Other");
    expect(await expectJson(postSession(other.id, start), 409)).toEqual({ error: "This session belongs to another task" });
});

test("session posts need the harness token and a known task, and validate their values", async () => {
    const { card } = await buildClaim("Validated");
    await expectJson(postSession("missing", start), 404);
    await expectJson(call(`/harness/tasks/${card.id}/sessions`, { method: "POST", auth: false, body: start }), 401);
    await expectJson(postSession(card.id, { ...start, attempt: 0 }), 400);
    expect((await taskOf(card.id)).sessions).toEqual([]);
    await expectJson(postSession(card.id, { ...start, purpose: "plan" }), 400);
    await expectJson(postSession(card.id, { ...start, started_at: "yesterday" }), 400);
    await expectJson(postSession(card.id, { ...start, summary: "x".repeat(2001) }), 400);
    await expectJson(postSession(card.id, { ...start, tokens: { input: -1, cached: 0, output: 0, reasoning: 0 } }), 400);
});

const gate = (body) => harness("/projects/todo-app/gate", { body });
const integration = { target: "integration", status: "passed", checked_at: "2026-12-19T12:00:00Z", commit: "abc123" };

test("a gate post is stored on the project, and an older check never replaces a newer one", async () => {
    expect((await expectJson(call("/projects"), 200))[0].gates).toEqual({ integration: null, main: null });
    const stored = await expectJson(gate(integration), 200);
    expect(stored.gates.integration).toEqual({ status: "passed", checked_at: "2026-12-19T12:00:00.000Z", commit: "abc123",
        url: null, merges: null, conditions: [] });
    await expectJson(gate({ ...integration, status: "failed", checked_at: "2026-12-18T12:00:00Z" }), 200);
    expect((await expectJson(call("/projects/todo-app/modules"), 200))).toEqual([]);
    const newer = await expectJson(gate({
        target: "integration", status: "failed", checked_at: "2026-12-19T13:00:00Z", commit: "def456",
        url: "https://sonar.example.test/dashboard", merges: 3,
        conditions: [{ metric: "coverage", actual: 71.2, threshold: 80, ok: false }],
    }), 200);
    expect(newer.gates.integration).toMatchObject({ status: "failed", merges: 3, conditions: [
        { metric: "coverage", actual: 71.2, threshold: 80, ok: false }] });
    expect(newer.gates.main).toBeNull();
});

test("a gate post validates its fields and needs a known project", async () => {
    await expectJson(gate({ ...integration, target: "staging" }), 400);
    await expectJson(gate({ ...integration, status: "unknown" }), 400);
    await expectJson(gate({ ...integration, checked_at: "soon" }), 400);
    await expectJson(harness("/projects/missing/gate", { body: integration }), 404);
    expect((await expectJson(call("/projects"), 200))[0].gates).toEqual({ integration: null, main: null });
});

test("a gate on a new project is stored per project", async () => {
    await project("shelfwise");
    await expectJson(harness("/projects/shelfwise/gate", { body: { ...integration, target: "main", status: "none" } }), 200);
    const projects = await expectJson(call("/projects"), 200);
    expect(projects.find(({ id }) => id === "shelfwise").gates.main).toMatchObject({ status: "none" });
    expect(projects.find(({ id }) => id === "todo-app").gates.main).toBeNull();
});
