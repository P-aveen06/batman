import { describe, expect, it } from "vitest";
import {
    formatAgo, formatClock, formatDayClock, formatDuration, plural, statusLabel, waitText,
} from "../../src/ui/format.js";

describe("format helpers", () => {
    it("formats durations and leaves out missing values", () => {
        expect(formatDuration(((9 * 60) + 5) * 60000)).toBe("9 h 5 min");
        expect(formatDuration(12 * 60000)).toBe("12 min");
        expect(formatDuration(2 * 60 * 60000)).toBe("2 h");
        expect(formatDuration(5000)).toBe("under a minute");
        expect(formatDuration(null)).toBeNull();
        expect(formatDuration(Number.NaN)).toBeNull();
    });

    it("says 0 min for zero and negative durations and under a minute up to 59999 ms", () => {
        expect(formatDuration(0)).toBe("0 min");
        expect(formatDuration(-1)).toBe("0 min");
        expect(formatDuration(-60000)).toBe("0 min");
        expect(formatDuration(1)).toBe("under a minute");
        expect(formatDuration(59999)).toBe("under a minute");
        expect(formatDuration(60000)).toBe("1 min");
    });

    it("formats clocks in 24 hour time and null when missing", () => {
        const iso = new Date(2026, 11, 22, 9, 42).toISOString();
        expect(formatClock(iso)).toBe("09:42");
        expect(formatClock(null)).toBeNull();
        expect(formatClock("not a date")).toBeNull();
    });

    it("adds the weekday only when the day is not today", () => {
        const now = new Date(2026, 11, 22, 12, 0);
        expect(formatDayClock(new Date(2026, 11, 22, 9, 42).toISOString(), now)).toBe("09:42");
        expect(formatDayClock(new Date(2026, 11, 21, 9, 42).toISOString(), now)).toMatch(/^\w{3} 09:42$/);
        expect(formatDayClock(null, now)).toBeNull();
    });

    it("gives minutes ago and longer spans in hours", () => {
        const now = new Date("2026-12-22T12:00:00Z");
        expect(formatAgo("2026-12-22T11:50:00Z", now)).toBe("10 min ago");
        expect(formatAgo("2026-12-22T11:59:30Z", now)).toBe("under a minute ago");
        expect(formatAgo("2026-12-22T08:24:00Z", now)).toBe("3 h 36 min ago");
        expect(formatAgo(null, now)).toBeNull();
        expect(formatAgo("bad", now)).toBeNull();
    });

    it("pluralises words", () => {
        expect(plural(1, "subtask")).toBe("1 subtask");
        expect(plural(0, "subtask")).toBe("0 subtasks");
        expect(plural(3, "time", "times")).toBe("3 times");
    });

    it("names the wait codes", () => {
        expect(waitText("usage_limit")).toBe("usage limit reached");
        expect(waitText("network")).toBe("connection lost");
        expect(waitText("service_down")).toBe("a service was down");
        expect(waitText("offline")).toBe("harness went offline");
        expect(waitText("other")).toBeNull();
    });

    it.each([
        [{ run_status: "needs_you" }, null, null, "Needs you"],
        [{ merged_at: "x", column: "in_pr" }, null, null, "Merged"],
        [{ merged_at: "x", run_status: "done", column: "build" }, null, null, "Merged"],
        [{ run_status: "done", column: "build" }, null, null, "Build finished"],
        [{ run_status: "done", column: "validation" }, null, null, "Checks passed"],
        [{ run_status: "done", column: "in_pr" }, null, null, "In PR"],
        [{ column: "build", run_status: "running" }, null, null, "Building"],
        [{ column: "build", run_status: "queued" }, null, null, "Queued"],
        [{ column: "validation", run_status: "running" }, null, null, "Being checked"],
        [{ column: "validation", run_status: "queued" }, null, null, "Queued for checks"],
        [{ column: "validation" }, null, null, "Queued for checks"],
        [{ column: "in_pr", run_status: "running" }, null, null, "Merging"],
        [{ column: "in_pr", run_status: "queued" }, null, null, "Queued to merge"],
        [{ column: "in_pr" }, null, null, "Queued to merge"],
        [{ column: "on_hold" }, null, null, "On hold"],
        [{ id: "n", column: "todo" }, null, "n", "Next up"],
        [{ id: "b", column: "todo", module_position: 2 }, { tasks: [{ id: "a", module_position: 1 }, { id: "b", module_position: 2 }] }, null, "Waiting for subtask 1"],
        [{ id: "a", column: "todo", module_position: 1 }, { tasks: [{ id: "a", module_position: 1 }] }, null, "To Do"],
        [{ id: "b", column: "todo", module_position: 2 }, { tasks: [{ id: "a", module_position: 1, run_status: "done", column: "in_pr" }, { id: "b", module_position: 2 }] }, null, "Waiting for subtask 1"],
        [{ id: "c", column: "todo", module_position: 3 }, { tasks: [{ id: "a", module_position: 1, merged_at: "x" }, { id: "c", module_position: 3 }] }, null, "To Do"],
    ])("labels a subtask %#", (task, module, next, expected) => {
        expect(statusLabel({ id: "x", ...task }, module, next)).toBe(expected);
    });
});
