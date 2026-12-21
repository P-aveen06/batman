import { describe, expect, it } from "vitest";
import { badgeText, columns, toBoardCards } from "../../src/ui/board-model.js";

describe("board model", () => {
    it("adapts cards without mutating API queues and shows lower positions first", () => {
        const late = { id: "late", position: 4 };
        const early = { id: "early", position: 1 };
        const building = { id: "building", position: 2 };
        const tasks = { todo: [late, early], build: [building] };
        expect(columns.map(({ key, title }) => [key, title])).toEqual([
            ["todo", "To Do"], ["build", "Build"], ["validation", "Code Validation"],
            ["in_pr", "In PR"], ["on_hold", "On Hold"],
        ]);
        expect(toBoardCards(tasks)).toEqual([
            { ...early, status: "todo" }, { ...late, status: "todo" }, { ...building, status: "build" },
        ]);
        expect(tasks.todo).toEqual([late, early]);
    });

    it.each([
        ["idle", "Idle"], ["queued", "Queued"], ["running", "Running"],
        ["paused", "Paused"], ["needs_you", "Needs you"], ["done", "Done"],
    ])("labels %s as %s", (run_status, label) => {
        expect(badgeText({ run_status, attempt: 0, last_gate: null }))
            .toEqual({ run: label, attempt: null, gate: null, stalled: null });
    });

    it.each([["ok", "Gate OK"], ["failed", "Gate failed"]])("labels a gate of %s", (last_gate, gate) => {
        expect(badgeText({ run_status: "done", attempt: 2, retry_limit: 3, last_gate }))
            .toEqual({ run: "Done", attempt: "Attempt 2 of 3", gate, stalled: null });
    });

    it("labels a stalled card without replacing its running badge", () => {
        expect(badgeText({ run_status: "running", stalled: true })).toMatchObject({ run: "Running", stalled: "Stalled" });
        expect(badgeText({ run_status: "running", stalled: false }).stalled).toBeNull();
    });
});
