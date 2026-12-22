import { describe, expect, it } from "vitest";
import {
    NOT_RECORDED,
    actionRows,
    buildFlow,
    durationOrNull,
    formatTokens,
    gateView,
    mainLine,
    oneGoStats,
    projectRows,
    sessionCountLine,
    sessionCounts,
    sessionRow,
    subtaskRows,
    timeSplit,
    tirionTime,
    tokenStats,
    totalsTiles,
} from "../../src/ui/run-log-model.js";

const NOW = "2026-12-22T12:00:00.000Z";
const T0 = "2026-12-22T08:00:00.000Z";
const T1 = "2026-12-22T09:00:00.000Z";
const T2 = "2026-12-22T09:10:00.000Z";
const HOUR = 3600000;
const names = new Map([["p1", "Shelfwise"], ["p2", "Chairtime"]]);
const projects = [{ id: "p1", name: "Shelfwise" }, { id: "p2", name: "Chairtime" }];

const merged = { task_id: "t1", title: "Alpha", project_id: "p1", outcome: "merged", at: T1 };
const stopped = { task_id: "t2", title: "Beta", project_id: "p2", outcome: "needs_you", at: T2 };

describe("durations and nulls", () => {
    it("shows Not recorded for a missing duration and a real duration otherwise", () => {
        expect(durationOrNull(null)).toBe(NOT_RECORDED);
        expect(durationOrNull(HOUR * 2)).toBe("2 h");
    });
});

describe("flow", () => {
    const timeline = [
        { kind: "work", started_at: T0, ended_at: T1, played_ms: HOUR, tasks: [merged], current: null },
        { kind: "pause", code: "usage_limit", started_at: T1, ended_at: T2, during: { task_id: "t2", title: "Beta", project_id: "p2" } },
        { kind: "work", started_at: T2, ended_at: null, played_ms: HOUR / 2, tasks: [stopped], current: { task_id: "t3", title: "Gamma", project_id: "p1" } },
    ];

    it("titles work and pauses and keeps oldest first, with a now node while open", () => {
        const items = buildFlow(timeline, projects, NOW);
        expect(items.map((i) => i.kind)).toEqual(["work", "pause", "work", "now"]);
        expect(items[0].title).toBe("Started, and played for 1 h");
        expect(items[2].title).toBe("Continued, and played for 30 min so far");
        expect(items[3].title).toBe("Now: running");
    });

    it("says what merged, what stopped to ask, what is building, and the pause reason", () => {
        const items = buildFlow(timeline, projects, NOW);
        expect(items[0].lines).toEqual(["1 subtask merged: 1 Shelfwise."]);
        expect(items[1].title).toBe("Unplugged for 10 min: usage limit reached");
        expect(items[1].lines[0]).toBe('It stopped during "Beta" (Chairtime). Its finished steps were kept.');
        expect(items[1].lines[1]).toBe("Continues from the last finished step; the unfinished step starts again.");
        expect(items[2].lines).toEqual(["1 stopped to ask you.", "Building now: Gamma, Shelfwise."]);
    });

    it("adds no reason for an unknown pause code and no now node when the last entry is closed", () => {
        const items = buildFlow([{ kind: "pause", code: "other", started_at: T0, ended_at: T1, during: null }], projects, NOW);
        expect(items).toHaveLength(1);
        expect(items[0].title).toBe("Unplugged for 1 h");
    });

    it("keeps the task list for the expander", () => {
        const items = buildFlow(timeline, projects, NOW);
        expect(items[0].tasks[0]).toMatchObject({ title: "Alpha", project: "Shelfwise" });
        expect(items[0].tasks[0].outcome).toEqual(["Merged", "ok"]);
    });
});

describe("totals", () => {
    const totals = {
        played_ms: 2 * HOUR, unplugged_ms: null, stops: 1,
        longest: { ms: HOUR, started_at: T0, ended_at: null }, merged: 1, needs_you: 0,
    };

    it("builds the six tiles from totals and leaves out missing values", () => {
        const tiles = totalsTiles({ totals, started_at: T0, now: NOW });
        expect(tiles.map((t) => t.id)).toEqual(["played", "unplugged", "waiting", "stops", "longest", "finished"]);
        expect(tiles[0].value).toBe("2 h");
        expect(tiles[0].sub).toMatch(/^of 4 h since it started, /);
        expect(tiles[1].value).toBe(NOT_RECORDED);
        expect(tiles[3]).toMatchObject({ value: "1 time", sub: "it stopped and continued" });
        expect(tiles[4].value).toBe("1 h");
        expect(tiles[5]).toMatchObject({ value: "1 subtask", sub: null });
    });

    it("uses plural forms and Not recorded for an absent longest run", () => {
        const tiles = totalsTiles({ totals: { ...totals, stops: 4, longest: null, needs_you: 2 }, started_at: null, now: NOW });
        expect(tiles[3]).toMatchObject({ value: "4 times", sub: "it stopped and continued" });
        expect(tiles[4]).toMatchObject({ value: NOT_RECORDED, sub: null });
        expect(tiles[0].sub).toBeNull();
        expect(tiles[5].sub).toBe("2 need you");
    });

    it("shows the time that was neither played nor unplugged, so the times add up to the total", () => {
        const MIN = 60000;
        const data = {
            totals: { ...totals, played_ms: 119 * MIN + 50000, unplugged_ms: 10 * MIN + 40000 },
            timeline: [{ kind: "work", started_at: T0 }], started_at: T0, now: "2026-12-22T10:24:10.000Z",
        };
        const tiles = totalsTiles(data);
        expect(tiles[0]).toMatchObject({ value: "1 h 59 min", sub: expect.stringMatching(/^of 2 h 24 min /) });
        expect(tiles[1].value).toBe("10 min");
        expect(tiles[2]).toMatchObject({ label: "Waiting", value: "15 min", sub: "nothing to build, or between subtasks" });
    });

    it("says the rest can be other projects' work when one project is shown", () => {
        const tile = totalsTiles({ totals, started_at: T0, now: NOW }, true)[2];
        expect(tile).toMatchObject({ label: "Other time", value: "2 h", sub: "other projects, or nothing to build" });
    });

    it("counts from a pause that came before the first work, and never goes below zero", () => {
        const data = { totals, timeline: [{ kind: "pause", started_at: T0 }, { kind: "work", started_at: T1 }], started_at: T1, now: NOW };
        expect(timeSplit(data)).toMatchObject({ startedAt: T0, totalMs: 4 * HOUR, waitingMs: 2 * HOUR });
        expect(timeSplit({ ...data, totals: { ...totals, played_ms: 5 * HOUR } }).waitingMs).toBe(0);
        expect(timeSplit({ totals, started_at: null, now: NOW })).toEqual({ startedAt: null, totalMs: null, waitingMs: null });
    });
});

describe("projects and gates", () => {
    it("describes building, switched-off and average lines", () => {
        const rows = projectRows([
            { id: "p1", name: "Shelfwise", state: "running", state_changed_at: null, played_ms: HOUR, merged: 3, average_ms: 600000, first_try: 2, building: true },
            { id: "p2", name: "Chairtime", state: "paused", state_changed_at: null, played_ms: 0, merged: 0, average_ms: null, first_try: null, building: false },
        ]);
        expect(rows[0].lines).toEqual(["Building now", "10 min on average, 2 passed first try"]);
        expect(rows[0].played).toBe("1 h");
        expect(rows[1].lines).toEqual(["Switched off"]);
    });

    it("shows Not checked yet for a missing or unchecked gate", () => {
        expect(gateView(null)).toMatchObject({ label: "Not checked yet", tone: "wait", url: null });
        expect(gateView({ status: "none" }).label).toBe("Not checked yet");
    });

    it("lists conditions only for a failed gate and keeps only https links", () => {
        const failed = gateView({
            status: "failed", checked_at: NOW, merges: 1, url: "javascript:alert(1)",
            conditions: [{ metric: "coverage", actual: 70, threshold: 80, ok: false }],
        });
        expect(failed).toMatchObject({ label: "Failed", tone: "you", url: null });
        expect(failed.conditions[0].text).toBe("coverage: 70, needs 80: not met");
        expect(failed.checked).toMatch(/after 1 merge$/);
        const passed = gateView({ status: "passed", checked_at: null, merges: null, url: "https://sonar.example/x", conditions: [] });
        expect(passed).toMatchObject({ label: "Passed", tone: "ok", checked: null, url: "https://sonar.example/x", conditions: [] });
    });

    it("states the main branch gate without guessing", () => {
        expect(mainLine(null)).toBe("Main branch: not checked yet");
        expect(mainLine({ status: "failed" })).toBe("Main branch: failed");
    });
});

describe("Tirion sessions", () => {
    const sessions = [
        { session_id: "a", task_id: "t1", started_at: T0, ended_at: T1, result: "completed", tokens: { input: 1000, cached: 900, output: 100, reasoning: 0 }, estimated_usd: 0.5, actions: { read: 2, command: 1, edit: 3, other: 0 } },
        { session_id: "b", task_id: "t2", started_at: T1, ended_at: T2, result: "interrupted", tokens: null, estimated_usd: null, actions: null },
        { session_id: "c", task_id: "t2", started_at: T2, ended_at: null, result: null, tokens: null, estimated_usd: null, actions: null },
    ];

    it("counts results and builds the count line", () => {
        const counts = sessionCounts(sessions);
        expect(counts).toMatchObject({ completed: 1, interrupted: 1, running: 1, failed: 0 });
        expect(sessionCountLine(counts)).toBe("1 completed, 1 interrupted, 1 running");
    });

    it("times only ended sessions and returns null when none ended", () => {
        expect(tirionTime(sessions, 2 * HOUR)).toEqual({ ms: HOUR + 600000, share: 58 });
        expect(tirionTime([sessions[2]], HOUR)).toEqual({ ms: null, share: null });
    });

    it("counts one-go subtasks and ignores interrupted sessions", () => {
        const tasks = [{ task_id: "t1", outcome: "merged" }, { task_id: "t2", outcome: "merged" }];
        expect(oneGoStats(sessions, tasks)).toEqual({ done: 2, of: 2 });
        expect(oneGoStats(sessions, [{ task_id: "t9", outcome: "merged" }])).toBeNull();
    });

    it("formats tokens, cache share and the estimate, or nothing", () => {
        expect(formatTokens(44200000)).toBe("44.2 million");
        expect(formatTokens(4500)).toBe("5 thousand");
        expect(formatTokens(42)).toBe("42");
        expect(tokenStats([sessions[1]])).toBeNull();
        expect(tokenStats(sessions)).toEqual({ total: "1 thousand", cachedPct: 90, usd: 0.5 });
    });

    it("sums the three action bars and scales them to the largest", () => {
        const rows = actionRows(sessions);
        expect(rows.map((r) => [r.value, r.pct])).toEqual([[2, 67], [1, 33], [3, 100]]);
        expect(actionRows([sessions[1]])).toBeNull();
    });

    it("builds a session row with purpose, tries and details, using Not recorded for gaps", () => {
        const row = sessionRow({ ...sessions[0], task_title: "Alpha", project_id: "p1", purpose: "fix", attempt: 2, files_changed: null, summary: "Did it", model: null }, names, NOW);
        expect(row).toMatchObject({ purpose: "Fix failed checks, try 2", project: "Shelfwise", actions: "6", files: NOT_RECORDED, result: ["Completed", "ok"] });
        expect(row.details).toMatchObject({ summary: "Did it", model: NOT_RECORDED, usd: "about $0.50" });
        const running = sessionRow({ ...sessions[2], task_title: "Beta", project_id: "p2", purpose: "write", attempt: 1, files_changed: 0 }, names, NOW);
        expect(running.result).toEqual(["Running", "run"]);
        expect(running.details.tokens).toBeNull();
    });
});

describe("subtasks", () => {
    const tasks = [
        { task_id: "a", title: "Short", module_title: null, project_id: "p1", started_at: T0, ended_at: T1, played_ms: 600000, unplugged_ms: 0, attempt: 1, outcome: "merged" },
        { task_id: "b", title: "Long", module_title: "Sales", project_id: "p2", started_at: null, ended_at: null, played_ms: 3600000, unplugged_ms: null, attempt: 2, outcome: "building" },
    ];

    it("keeps the given order for newest first and sorts by played time for longest first", () => {
        expect(subtaskRows(tasks, names, "new").map((r) => r.key)).toEqual(["a", "b"]);
        expect(subtaskRows(tasks, names, "longest").map((r) => r.key)).toEqual(["b", "a"]);
        expect(tasks[0].task_id).toBe("a");
    });

    it("fills the cells from real values and says Not recorded or Now where needed", () => {
        const [short, long] = subtaskRows(tasks, names, "new");
        expect(short).toMatchObject({ module: null, unplugged: "–", tries: "1", result: ["Merged", "ok"], played: "10 min" });
        expect(long).toMatchObject({ started: NOT_RECORDED, ended: "Now", unplugged: NOT_RECORDED, module: "Sales", result: ["Building", "run"] });
    });
});

describe("clock times with the day when it is not today", () => {
    const today = new Date(2026, 11, 22, 12, 0).toISOString();
    const sameDay = new Date(2026, 11, 22, 9, 30).toISOString();
    const otherDay = new Date(2026, 11, 21, 9, 30).toISOString();

    it("says switched off at a clock time today and with the day otherwise", () => {
        const [today1] = projectRows([{ id: "p", name: "P", state: "paused", state_changed_at: sameDay, merged: 0 }], today);
        expect(today1.lines).toEqual(["Switched off at 09:30"]);
        const [earlier] = projectRows([{ id: "p", name: "P", state: "paused", state_changed_at: otherDay, merged: 0 }], today);
        expect(earlier.lines[0]).toMatch(/^Switched off \w{3} 09:30$/);
    });

    it("says checked at a clock time today and with the day otherwise", () => {
        const base = { status: "passed", merges: null, url: null, conditions: [] };
        expect(gateView({ ...base, checked_at: sameDay }, today).checked).toBe("Checked at 09:30");
        expect(gateView({ ...base, checked_at: otherDay }, today).checked).toMatch(/^Checked \w{3} 09:30$/);
    });

    it("shows the day for subtask and session times that are not today", () => {
        const [row] = subtaskRows([
            { task_id: "a", title: "A", project_id: "p1", started_at: otherDay, ended_at: otherDay, played_ms: 1, unplugged_ms: 0, attempt: 1, outcome: "merged" },
        ], names, "new", today);
        expect(row.started).toMatch(/^\w{3} 09:30$/);
        expect(row.ended).toMatch(/^\w{3} 09:30$/);
        const [sameRow] = subtaskRows([
            { task_id: "b", title: "B", project_id: "p1", started_at: sameDay, ended_at: sameDay, played_ms: 1, unplugged_ms: 0, attempt: 1, outcome: "merged" },
        ], names, "new", today);
        expect(sameRow.started).toBe("09:30");
    });

    it("names the known gate metrics and keeps other names", () => {
        const failed = gateView({
            status: "failed", checked_at: null, merges: null, url: null,
            conditions: [
                { metric: "new_coverage", actual: 40, threshold: 80, ok: false },
                { metric: "new_violations", actual: 3, threshold: 0, ok: false },
                { metric: "custom_metric", actual: 1, threshold: 2, ok: true },
            ],
        });
        expect(failed.conditions.map((c) => c.text)).toEqual([
            "Coverage on new code: 40, needs 80: not met",
            "New issues: 3, needs 0: not met",
            "custom_metric: 1, needs 2: met",
        ]);
    });
});
