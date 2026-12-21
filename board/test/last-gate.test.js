import { expect, test } from "vitest";
import { call, create, expectJson, harness, seedBuildLease, setTime, useBoard } from "./support.js";

useBoard();

test("lists the newest quality gate per task, breaking timestamp ties by insertion order", async () => {
    const ok = await create("Green");
    const failed = await create("Red");
    const none = await create("Unchecked");
    setTime("2026-12-19T12:00:00.000Z");
    const epochs = new Map([[ok.id, await seedBuildLease(ok.id)], [failed.id, await seedBuildLease(failed.id)]]);
    const record = (task, idempotency_key, details, kind = "quality_gate") => expectJson(
        harness(`/tasks/${task.id}/events`, {
            epoch: epochs.get(task.id),
            body: { kind, summary: "Checked", actor: "validator", idempotency_key, details },
        }), 200,
    );
    await record(ok, "old-failure", { status: "ERROR" });
    await record(failed, "old-success", { status: "OK" });
    await record(failed, "missing-status", {});
    setTime("2026-12-19T12:01:00.000Z");
    await record(ok, "new-success", { status: "OK" });
    await record(ok, "unrelated", { status: "ERROR" }, "validation_note");

    const { todo } = await expectJson(call("/tasks"), 200);
    expect(todo.map(({ id, last_gate }) => [id, last_gate])).toEqual([
        [ok.id, "ok"], [failed.id, "failed"], [none.id, null],
    ]);
});
