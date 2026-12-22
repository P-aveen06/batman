import { describe, expect, it, vi } from "vitest";
import {
    builtByProject, chartReading, firstTryTile, hourTicks, mergedOverTime, needsYouIds, outcomeGroups, projectSummaries, reportWindow,
    sortNeedsYou, stopReason, subtaskTimes, summaryOf, tirionStrip, tirionTile, troubles, windowText,
} from "../../src/ui/report-model.js";
import { at, needsYouDetail, NOW, reportLog, reportProjects } from "./report-fixture.js";

vi.mock("../../src/ui/run-config.js", () => ({ REAL_RUN_PROJECTS: ["shelf", "desk"], RUN_STARTED_AT: null }));

const time = (minutes) => Date.parse(at(minutes));
const text = (summary) => summary.headline.map((part) => part.text);
const empty = { timeline: [], tasks: [], sessions: [] };
const removed = { ...reportLog().tasks[0], task_id: "gone", title: null, outcome: "queued" };

describe("the time a report covers", () => {
    it("ends with the last thing that happened, not with now", () => {
        const window = reportWindow(reportLog());
        expect(window).toEqual({ start: time(0), end: time(360), isOpen: false });
        expect(windowText(window, new Date(NOW))).toMatch(/\d\d:\d\d to \d\d:\d\d$/);
    });

    it("runs to now while something is still going on", () => {
        const log = reportLog();
        log.timeline.at(-1).ended_at = null;
        const window = reportWindow(log);
        expect(window).toMatchObject({ end: Date.parse(NOW), isOpen: true });
        expect(windowText(window, new Date(NOW))).toMatch(/ to now$/);
    });

    it("is nothing before the first work", () => {
        expect(reportWindow(reportLog(empty))).toBeNull();
        expect(reportWindow(null)).toBeNull();
        expect(summaryOf(reportLog(empty))).toBeNull();
    });
});

describe("the headline", () => {
    it("says what merged, what needs you and how often it stopped", () => {
        const summary = summaryOf(reportLog());
        expect(text(summary)).toEqual(["3 subtasks merged", "1 needs you", "it stopped 2 times"]);
        expect(summary).toMatchObject({ merged: 3, needsYou: 1, played: "5 h" });
        expect(summary.lines).toEqual(["It worked for 5 h of 6 h.", "The longest stop took 30 min: the usage limit was reached."]);
    });

    it("says so when nothing merged and nothing stopped, and names the current work", () => {
        const work = { kind: "work", started_at: at(0), ended_at: null, played_ms: 1, tasks: [], current: { task_id: "x", title: "Card x", project_id: "shelf" } };
        const summary = summaryOf(reportLog({ timeline: [work], tasks: [] }));
        expect(text(summary)).toEqual(["Nothing merged yet", "it never stopped"]);
        expect(summary.lines.at(-1)).toBe('It is building "Card x" now.');
    });

    it("does not guess an unknown reason", () => {
        expect(stopReason("something")).toBe("no reason was recorded");
    });
});

describe("how the subtasks ended", () => {
    it("puts every subtask in one group", () => {
        const open = { ...reportLog().tasks[0], task_id: "o", outcome: "on_hold" };
        const groups = outcomeGroups([...reportLog().tasks, open, removed]);
        expect(groups.map((group) => [group.id, group.count])).toEqual([["first", 2], ["retried", 1], ["needs_you", 1], ["open", 1], ["removed", 1]]);
    });

    it("leaves out removed cards when there are none, and never counts them as merged", () => {
        expect(outcomeGroups(reportLog().tasks).map((group) => group.id)).not.toContain("removed");
        expect(summaryOf(reportLog({ tasks: [{ ...removed, outcome: "merged" }] })).merged).toBe(0);
    });

    it("gives the share that merged on the first try", () => {
        expect(firstTryTile(reportLog())).toEqual({ value: "67%", sub: "2 of 3 merged" });
        expect(firstTryTile(reportLog({ tasks: [] }))).toBeNull();
    });
});

describe("merged over time", () => {
    it("counts each project and keeps the order of the real run", () => {
        const chart = mergedOverTime(reportLog());
        expect(chart.series.map((item) => [item.id, item.tone, item.times.length])).toEqual([["shelf", 0, 2], ["desk", 1, 1]]);
        expect(chart.total).toBe(3);
        expect(chartReading(chart, time(55))).toMatchObject({ total: 2, latest: "Card b", isStopped: false });
        expect(chartReading(chart, time(65)).isStopped).toBe(true);
        expect(chartReading(chart, time(1))).toMatchObject({ total: 0, latest: null });
    });

    it("adds up the projects after the second when there are more than three", () => {
        const ids = ["shelf", "desk", "p3", "p4"];
        const tasks = ids.map((id) => ({ ...reportLog().tasks[0], task_id: id, project_id: id }));
        const events = ids.map((id, index) => ({ task_id: id, title: id, project_id: id, outcome: "merged", at: at(index + 1) }));
        const timeline = [{ kind: "work", started_at: at(0), ended_at: at(60), played_ms: 1, tasks: events, current: null }];
        const chart = mergedOverTime(reportLog({ tasks, timeline }));
        expect(chart.series.map((item) => [item.name, item.times.length])).toEqual([["Shelf", 1], ["Desk", 1], ["Other projects", 2]]);
    });

    it.each([[60, 7], [420, 7], [6000, 7], [60000, 8]])("shows a few clock times for %i minutes", (minutes, most) => {
        const ticks = hourTicks({ start: time(3), end: time(minutes) });
        expect(ticks.length).toBeGreaterThan(1);
        expect(ticks.length).toBeLessThanOrEqual(most);
    });
});

describe("projects, times and Tirion", () => {
    it("lists the projects of the run with their gate and what is left", () => {
        const rows = projectSummaries(reportLog(), reportProjects);
        expect(rows.map((row) => [row.id, row.merged, row.average])).toEqual([["shelf", 2, "7 min"], ["desk", 1, "25 min"]]);
        expect(rows[0].done).toEqual({ merged: 2, total: 10 });
        expect(projectSummaries(reportLog(), null)[0]).toMatchObject({ done: null, gate: null });
    });

    it("sorts the merged subtasks by the time they took", () => {
        const times = subtaskTimes(reportLog());
        expect(times).toMatchObject({ average: "14 min", longest: "25 min" });
        expect(times.bins.map((bin) => bin.count)).toEqual([0, 1, 1, 0, 1]);
        expect(subtaskTimes(reportLog({ tasks: [] }))).toBeNull();
    });

    it("counts sessions, and says when no tokens were recorded", () => {
        expect(tirionTile(reportLog())).toEqual({ count: 3, tokens: "3 thousand tokens" });
        expect(tirionTile(reportLog({ sessions: [] })).tokens).toBe("tokens not recorded");
    });

    it("shows the session time per quarter of an hour, and the stops", () => {
        const strip = tirionStrip(reportLog());
        expect(strip.cellText).toBe("15 minutes");
        expect(strip.rows.map((row) => [row.name, row.total])).toEqual([["Shelf", "15 min"], ["Desk", "2 min"]]);
        expect(strip.rows[0].cells.slice(0, 4).map((cell) => cell.level)).toEqual([3, 0, 0, 2]);
        expect(strip.stops.total).toBe("40 min");
        expect(strip.stops.cells[8].level).toBe(4);
    });

    it("uses longer boxes for a long run", () => {
        const log = reportLog();
        log.timeline.at(-1).ended_at = at(60 * 40);
        expect(tirionStrip(log).cellText).toBe("1 h");
    });
});

describe("what went wrong", () => {
    it("names the stops, the extra tries, the unfinished sessions and the failed gate", () => {
        const log = reportLog();
        const items = troubles(log, projectSummaries(log, reportProjects));
        expect(items.map((item) => item.title)).toEqual([
            "It stopped 2 times, 40 min in total",
            "2 subtasks needed more than one try",
            "Tirion sessions that didn't finish: 1 interrupted",
            "The Sonar gate fails on Desk",
        ]);
        expect(items[0].lines[1]).toMatch(/10 min: the harness went offline, during "Card c"\.$/);
        expect(items[1].lines).toEqual(["Card d: needs you, try 3.", "Card b: merged, try 2."]);
        expect(items[2].lines).toEqual(["1 session went into fixing failed checks."]);
    });

    it("sums up what doesn't fit and says when cards are gone", () => {
        const stop = (minute) => ({ kind: "pause", code: "network", started_at: at(minute), ended_at: at(minute + 1), during: null });
        const tries = [1, 2, 3, 4, 5].map((n) => ({ ...reportLog().tasks[0], task_id: `t${n}`, attempt: 2, outcome: "todo" }));
        const fixes = [{ ...reportLog().sessions[1] }];
        const items = troubles(reportLog({ timeline: [1, 5, 9, 13, 17].map(stop), tasks: [...tries, removed], sessions: fixes }), []);
        expect(items[0].lines.at(-1)).toBe("2 shorter stops more.");
        expect(items[1].lines.at(-1)).toBe("1 more in the Run log.");
        expect(items[1].lines[0]).toBe("Card a: not finished, try 2.");
        expect(items[2].title).toBe("Some checks failed at first");
        expect(items[3].title).toBe("1 subtask ran and was removed from the board later");
    });

    it("is empty for a clean run", () => {
        const [work] = reportLog().timeline;
        expect(troubles(reportLog({ timeline: [work], tasks: [], sessions: [] }), [])).toEqual([]);
    });
});

describe("what was built and what needs you", () => {
    it("lists merged subtasks by project in the order they merged", () => {
        const built = builtByProject(reportLog());
        expect(built.map((project) => [project.name, project.tasks.map((task) => task.id)])).toEqual([["Shelf", ["a", "c"]], ["Desk", ["b"]]]);
        expect(built[0].tasks[0].module).toBe("Module one");
    });

    it("puts the subtask that holds up the most first, and drops solved ones", () => {
        expect(needsYouIds(reportLog())).toEqual(["d"]);
        const details = [needsYouDetail("x", 0), needsYouDetail("y", 4), needsYouDetail("z", 9, { run_status: "queued" })];
        expect(sortNeedsYou(details).map((detail) => detail.task.id)).toEqual(["y", "x"]);
    });
});
