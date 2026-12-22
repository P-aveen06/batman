import { expect, test } from "vitest";
import {
    call, claimIn, create, expectJson, harness, mergeCard, move, project, running, setTime, subtask, taskOf, useBoard, moduleOf,
} from "./support.js";

useBoard();

const runLog = (query = "") => expectJson(call(`/run-log${query}`), 200);
const at = (minute) => setTime(`2026-12-19T12:${String(minute).padStart(2, "0")}:00.000Z`);

async function queued(title, projects = ["todo-app"]) {
    const card = await create(title, { autopilot: true, project_id: projects[0] });
    await expectJson(move(card.id, "build"), 200);
    return card;
}

// Claims at minute `start` and reports the result at `start + 1`, so the work span has real length.
async function play(projects, start, outcome, fields = {}) {
    at(start);
    const claimed = await expectJson(claimIn(projects), 200);
    at(start + 1);
    await expectJson(harness(`/tasks/${claimed.task.id}/result`, {
        epoch: claimed.lease.epoch_id,
        body: { job: claimed.lease.job, outcome, idempotency_key: `play-${start}`, ...fields },
    }), 200);
}

test("a red on the last try is parked and needs you, so its span and its row read needs_you", async () => {
    const card = await queued("Last try");
    await play(["todo-app"], 1, "done");
    await play(["todo-app"], 3, "red");
    await play(["todo-app"], 5, "done");
    await play(["todo-app"], 7, "red");
    await play(["todo-app"], 9, "done");
    await play(["todo-app"], 11, "red");
    expect(await taskOf(card.id)).toMatchObject({ task: { column: "on_hold", run_status: "needs_you", attempt: 3 } });

    const log = await runLog();
    expect(log.totals.needs_you).toBe(1);
    const work = log.timeline.filter((item) => item.kind === "work");
    expect(work.flatMap((item) => item.tasks)).toContainEqual(expect.objectContaining({ task_id: card.id, outcome: "needs_you" }));
    expect(log.tasks.find((row) => row.task_id === card.id)).toMatchObject({ outcome: "needs_you" });
});

test("a card that needs you counts as needing you even when its work is before the requested window", async () => {
    const card = await queued("Stopped early");
    await play(["todo-app"], 1, "failed", { remarks: "Broke" });
    at(10);
    const log = await runLog("?from=2026-12-19T12:05:00.000Z");
    expect(log.timeline.filter((item) => item.kind === "work")).toEqual([]);
    expect(log.totals).toMatchObject({ played_ms: 0, merged: 0, needs_you: 1 });
    expect(log.tasks).toEqual([]);
    expect((await taskOf(card.id)).task.run_status).toBe("needs_you");
});

test("merges count only from the start of the log, and not at all when there are no spans", async () => {
    expect((await runLog()).totals).toMatchObject({ merged: 0, needs_you: 0 });
    await project("alpha");
    await running("alpha");
    await moduleOf("alpha", { key: "solo", title: "Solo", tasks: [subtask("only")] });
    at(1);
    const picked = await expectJson(claimIn(["alpha"]), 200);
    at(2);
    await mergeCard(picked, ["alpha"]);
    expect((await runLog()).totals.merged).toBe(1);
    const windowed = await runLog("?from=2026-12-19T12:05:00.000Z");
    expect(windowed.totals.merged).toBe(0);
    expect(windowed.projects.find(({ id }) => id === "alpha")).toMatchObject({ merged: 0, first_try: 0, average_ms: null });
});

test("the project list counts modules, subtasks and states for each project", async () => {
    await project("alpha");
    await moduleOf("alpha", { key: "one", title: "One", tasks: [subtask("a"), subtask("b")] });
    await project("bravo");
    const loose = await create("Loose card", { project_id: "bravo" });
    const list = await expectJson(call("/projects"), 200);
    const counts = Object.fromEntries(list.map(({ id, counts: value }) => [id, value]));
    expect(counts.alpha).toEqual({ modules: 1, modules_done: 0, tasks: 2, merged: 0, todo: 2, active: 0, needs_you: 0, open: 2, autopilot: 2 });
    expect(counts.bravo).toEqual({ modules: 0, modules_done: 0, tasks: 1, merged: 0, todo: 1, active: 0, needs_you: 0, open: 1, autopilot: 0 });
    expect(loose.project_id).toBe("bravo");
    const single = await expectJson(call("/projects/alpha", { method: "PATCH", body: { description: "Demo" } }), 200);
    expect(single.counts).toEqual(counts.alpha);
});

test("health failures carry a project, unique by service and project, and at most 50", async () => {
    const checkedAt = "2026-12-19T12:00:00.000Z";
    setTime(checkedAt);
    const failures = [
        { service: "sonar", status: 401, project: "alpha" },
        { service: "sonar", status: 401, project: "bravo" },
    ];
    const saved = await expectJson(harness("/health", { body: { healthy: false, failures } }), 200);
    expect(saved).toEqual({ healthy: false, failures, checked_at: checkedAt });
    expect(await expectJson(call("/health"), 200)).toEqual(saved);

    const bad = (list) => harness("/health", { body: { healthy: false, failures: list } });
    await expectJson(bad([{ service: "sonar", status: 401, project: "alpha" }, { service: "sonar", status: 403, project: "alpha" }]), 400);
    await expectJson(bad([{ service: "github", status: 401, project: "Not A Slug" }]), 400);
    await expectJson(bad([{ service: "github", status: 401, project: "x".repeat(41) }]), 400);
    const tooMany = Array.from({ length: 51 }, (_, index) => ({ service: "sonar", status: 401, project: `p${index}` }));
    await expectJson(bad(tooMany), 400);
    const fifty = tooMany.slice(0, 50);
    expect((await expectJson(harness("/health", { body: { healthy: false, failures: fifty } }), 200)).failures).toHaveLength(50);
});
