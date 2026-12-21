import { describe, expect, test } from "vitest";
import { COLUMNS, jobResult, manualMove, queuePosition, runDay, runLimitError } from "../src/worker/rules.js";

function task(column, values) {
    return { column, run_status: "queued", attempt: 0, retry_limit: 3, ...values };
}

describe("manual moves", () => {
    test("only To Do and a task held from Build can enter Build manually", () => {
        const expected = { column: "build", run_status: "queued", countRun: true, attempt: 1 };
        expect(manualMove(task("todo"), "build")).toMatchObject(expected);
        expect(manualMove(task("on_hold", { held_from: "build" }), "build")).toMatchObject(expected);
        expect(manualMove(task("on_hold", { held_from: "build", attempt: 2 }), "build")).toMatchObject({
            ...expected, attempt: 2,
        });
        expect(manualMove(task("on_hold", { held_from: "validation" }), "build")).toMatchObject({ status: 409 });
        expect(manualMove(task("validation"), "build")).toMatchObject({ status: 409 });
    });

    test.each([["build", "validation"], ["validation", "in_pr"]])("requires a done %s job to move to %s", (from, to) => {
        expect(manualMove(task(from, { run_status: "done" }), to)).toMatchObject({ column: to, run_status: "queued" });
        for (const run_status of ["queued", "running", "paused", "needs_you"]) {
            expect(manualMove(task(from, { run_status }), to)).toMatchObject({ status: 409 });
        }
    });

    test.each(COLUMNS.filter((column) => column !== "on_hold"))("holds %s immediately or requests a running job to park", (column) => {
        expect(manualMove(task(column), "on_hold")).toMatchObject({
            column: "on_hold", held_from: column, run_status: "paused", hold_requested: false,
        });
        expect(manualMove(task(column, { run_status: "running" }), "on_hold")).toEqual({
            column, hold_requested: true, kind: "hold_requested",
        });
    });

    test.each(COLUMNS.filter((column) => column !== "on_hold"))("resumes to the original %s column", (column) => {
        expect(manualMove(task("on_hold", { held_from: column }), column)).toMatchObject({
            column, held_from: null, kind: "resume", run_status: column === "todo" ? "idle" : "queued",
        });
    });

    test("resets attempt on a move to To Do unless the task is running", () => {
        expect(manualMove(task("on_hold", { attempt: 2, held_from: "validation" }), "todo")).toMatchObject({
            column: "todo", attempt: 0, held_from: null, run_status: "idle",
        });
        expect(manualMove(task("build", { run_status: "running" }), "todo")).toMatchObject({ status: 409 });
    });

    test.each(COLUMNS)("allows %s reordering without touching run state", (column) => {
        expect(manualMove(task(column), column)).toEqual({ column, kind: "moved" });
    });

    test("refuses a skipped or reverse stage", () => {
        for (const [from, to] of [["todo", "validation"], ["build", "in_pr"], ["in_pr", "validation"]]) {
            expect(manualMove(task(from, { run_status: "done" }), to)).toMatchObject({ status: 409 });
        }
    });
});

test("queue positions preserve reorders without a target and append cross-column moves by default", () => {
    const queued = task("build", { position: 2 });
    const running = { ...queued, run_status: "running" };
    expect(queuePosition(queued, manualMove(queued, "build"))).toBe(2);
    expect(queuePosition(queued, manualMove(queued, "build"), 1)).toBe(1);
    expect(queuePosition(queued, manualMove(queued, "on_hold"))).toBe(Number.MAX_SAFE_INTEGER);
    expect(queuePosition(running, manualMove(running, "on_hold"), 1)).toBe(2);
});

test("daily quota accepts 9, rejects 10, and changes key at midnight IST", () => {
    const before = runDay(new Date("2026-12-19T18:29:59.999Z"), "Asia/Kolkata");
    const after = runDay(new Date("2026-12-19T18:30:00.000Z"), "Asia/Kolkata");
    expect([before, after]).toEqual(["2026-12-19", "2026-12-20"]);
    const counts = { [before]: 9 };
    expect(runLimitError(counts[before], 10)).toBeNull();
    expect(runLimitError(++counts[before], 10)).toEqual({ status: 429, error: "10 of 10 runs used today" });
    expect(runLimitError(counts[after] ?? 0, 10)).toBeNull();
});

test("validation increments the attempt up to the retry limit, then parks the task", () => {
    expect(jobResult(task("validation", { attempt: 1 }), "validation", "red")).toMatchObject({
        column: "build", attempt: 2, run_status: "queued",
    });
    expect(jobResult(task("validation", { attempt: 2 }), "validation", "red")).toMatchObject({
        column: "build", attempt: 3, run_status: "queued",
    });
    expect(jobResult(task("validation", { attempt: 3 }), "validation", "red")).toMatchObject({
        column: "on_hold", held_from: "validation", run_status: "needs_you",
    });
    expect(jobResult(task("build"), "build", "red")).toMatchObject({ status: 409 });
});

test.each([1, 2])("parks at the retry limit of %i without incrementing the final attempt", (retry_limit) => {
    const validating = task("validation", { attempt: 1, retry_limit });
    const red = (current) => jobResult(current, "validation", "red");
    if (retry_limit === 2) {
        expect(red(validating)).toMatchObject({ column: "build", attempt: 2, run_status: "queued" });
    }
    const final = { ...validating, attempt: retry_limit };
    expect({ ...final, ...red(final) }).toMatchObject({ column: "on_hold", run_status: "needs_you", attempt: retry_limit });
});

test("parks a resumed validation that reds again at the retry limit", () => {
    const held = task("on_hold", { held_from: "validation", run_status: "needs_you", attempt: 2, retry_limit: 2 });
    const resumed = { ...held, ...manualMove(held, "validation"), run_status: "running" };
    expect({ ...resumed, ...jobResult(resumed, "validation", "red") }).toMatchObject({
        column: "on_hold", run_status: "needs_you", attempt: held.retry_limit,
    });
});

test("outcomes other than done or validation red stop in place unless a hold was requested", () => {
    const running = task("build", { run_status: "running" });
    expect(jobResult(running, "build", "paused")).toMatchObject({ column: "build", run_status: "paused" });
    expect(jobResult(running, "build", "failed")).toMatchObject({ column: "build", run_status: "needs_you" });
    expect(jobResult({ ...running, hold_requested: true }, "build", "done")).toMatchObject({
        column: "on_hold", held_from: "build", run_status: "paused", hold_requested: false,
    });
});
