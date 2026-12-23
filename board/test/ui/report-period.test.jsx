import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/ui/App.jsx";
import "../../src/ui/pages/ReportPage.jsx";
import { readSeen } from "../../src/ui/morning.js";
import { asOfPeriod, builtByProject, chartReading, hourTicks, mergedOverTime, summaryOf, tirionStrip } from "../../src/ui/report-model.js";
import { dayKey, moveDay, periodNotes, reportParams, reportPeriod } from "../../src/ui/report-period.js";
import { stubApi } from "./fetch-mock.js";
import { at, needsYouDetail, NOW, reportLog, reportProjects, START } from "./report-fixture.js";

const now = new Date(2026, 11, 23, 9, 0);
const local = (day, hour = 0) => new Date(2026, 11, day, hour).toISOString();
const params = (text) => reportParams(new URLSearchParams(text));
const HOUR = 3600000;

vi.mock("../../src/ui/run-config.js", () => ({ REAL_RUN_PROJECTS: ["shelf", "desk"], RUN_STARTED_AT: "2026-12-22T22:00:00.000Z" }));

describe("the period of the report", () => {
    it("reads only known periods from the address", () => {
        expect(params("of=tests")).toEqual({ of: "tests" });
        expect(params("days=7")).toEqual({ days: 7 });
        expect(params("day=2026-12-22")).toEqual({ day: "2026-12-22" });
        for (const text of ["", "days=9", "day=2026-02-31", "day=yesterday", "of=x"]) expect(params(text)).toEqual({});
    });

    it("turns the choice into a start and an end", () => {
        expect(reportPeriod({}, now, START)).toMatchObject({ id: "real", from: START, to: null, isWaiting: false });
        expect(reportPeriod({ of: "tests" }, now, START)).toMatchObject({ from: null, to: START, isPast: true });
        expect(reportPeriod({ days: 7 }, now, START)).toMatchObject({ from: local(17), to: null, isPast: false });
        expect(reportPeriod({ days: 15 }, now, START).from).toBe(local(9));
        expect(reportPeriod({ day: "2026-12-22" }, now, START)).toMatchObject({ from: local(22), to: local(23), isPast: true });
        expect(reportPeriod({ day: "2026-12-23" }, now, START).isPast).toBe(false);
        expect(reportPeriod({ day: "2026-12-24" }, now, START).empty).toBe("This day hasn't started yet.");
    });

    it("moves by a day across a month", () => {
        expect(dayKey(now)).toBe("2026-12-23");
        expect(moveDay("2026-12-01", -1)).toBe("2026-11-30");
        expect(moveDay("2026-12-31", 1)).toBe("2027-01-01");
    });

    it("says when test runs are counted", () => {
        const start = Date.parse(START);
        const days = reportPeriod({ days: 7 }, now, START);
        expect(periodNotes(days, { window: { start: start - 1, end: start + 1 }, untimed: 0 }, START)[0]).toMatch(/^This period also counts test runs\. The real run started on /);
        expect(periodNotes(days, { window: { start: start - 2, end: start }, untimed: 0 }, START)[0]).toMatch(/^These are test runs\. The real run started on /);
        expect(periodNotes(days, { window: { start, end: start + 1 }, untimed: 0 }, START)).toEqual([]);
        expect(periodNotes(days, { window: { start, end: start + 1 }, untimed: 0 }, null)).toEqual(["These are test runs. The real run hasn't started yet."]);
        expect(periodNotes(reportPeriod({}, now, START), { window: { start, end: start + 1 }, untimed: 0 }, START)).toEqual([]);
        expect(periodNotes(reportPeriod({ day: "2026-12-22" }, now, START), { window: { start, end: start + 1 }, untimed: 0 }, START)).toHaveLength(2);
    });

    it("says how many merged without a recorded run", () => {
        const window = { start: Date.parse(START), end: Date.parse(NOW) };
        const days = reportPeriod({ days: 7 }, now, START);
        expect(periodNotes(days, { window, untimed: 1 }, START)).toEqual(["1 more subtask merged without a recorded run, so the report doesn't count it."]);
        expect(periodNotes(days, { window, untimed: 42 }, START)[0]).toMatch(/^42 more subtasks merged .* count them\.$/);
        const log = reportLog();
        expect(summaryOf({ ...log, totals: { ...log.totals, merged: 5 } }).untimed).toBe(2);
    });
});

describe("a period that is over", () => {
    const log = reportLog({ now: at(300) });
    log.timeline[4] = { ...log.timeline[4], ended_at: null, tasks: [], current: { title: "Card e" } };
    log.tasks.push({ ...log.tasks[0], task_id: "e" }, { ...log.tasks[0], task_id: "f", outcome: "building" });
    log.sessions[2] = { ...log.sessions[2], ended_at: at(400) };

    it("doesn't count what merged later or say that it goes on", () => {
        const past = asOfPeriod(log, true);
        expect(past.tasks.map((task) => task.outcome)).toEqual(["merged", "merged", "merged", "needs_you", "later", "later"]);
        expect(past.sessions[2].ended_at).toBe(at(300));
        const summary = summaryOf(past, true);
        expect(summary).toMatchObject({ merged: 3, window: { isOpen: false, end: Date.parse(at(300)) } });
        expect(summary.lines.join(" ")).not.toContain("now");
        expect(asOfPeriod(log, false)).toBe(log);
    });

    it("doesn't say yet when nothing merged", () => {
        const none = reportLog({ tasks: [] });
        expect(summaryOf(none, true).headline[0].text).toBe("Nothing merged");
        expect(summaryOf(none).headline[0].text).toBe("Nothing merged yet");
    });
});

describe("a period of many days", () => {
    const log = reportLog({ now: local(23, 9) });
    log.timeline[0] = { ...log.timeline[0], started_at: local(9, 20) };

    it("puts dates on the axes and on every time", () => {
        const ticks = hourTicks(mergedOverTime(log).window);
        expect(ticks.length).toBeLessThanOrEqual(7);
        for (const tick of ticks) expect(tick.label).toMatch(/^\d+ Dec$/);
        const strip = tirionStrip(log);
        expect(new Date(strip.rows[0].cells[0].start).getMinutes()).toBe(0);
        expect(strip.rows[0].cells.length).toBeLessThanOrEqual(48);
        expect(strip.labels.filter(Boolean)).toEqual(ticks.map((tick) => tick.label));
        expect(strip.rows[0].cells[1].label).toMatch(/^\d+ Dec, /);
        expect(builtByProject(log)[0].tasks[0].clock).toMatch(/^2[23] Dec, /);
        expect(chartReading(mergedOverTime(log), Date.parse(local(12))).clock).toBe("12 Dec, 12:00 AM");
    });

    it("keeps short times inside one day, up to midnight", () => {
        const day = reportLog();
        day.timeline = [{ ...day.timeline[0], started_at: local(22, 12), ended_at: local(23), tasks: [{ ...day.timeline[0].tasks[0], at: local(22, 13) }] }];
        expect(builtByProject(day)[0].tasks[0].clock).toBe("1:00 PM");
        expect(hourTicks({ start: Date.parse(local(22)), end: Date.parse(local(22)) + 20 * HOUR })[0].label).toBe("22 Dec");
    });
});

describe("choosing a period on the page", () => {
    const open = (hash, log = reportLog()) => {
        window.location.hash = hash;
        const mock = stubApi({
            "GET /projects": reportProjects,
            "GET /tasks/d": needsYouDetail("d", 2),
            "GET /status": null, "GET /health": null, "GET /run-log": log,
        });
        render(<App />);
        return () => mock.mock.calls.map(([url]) => url).filter((url) => url.startsWith("/api/run-log")).at(-1);
    };
    const query = (from, to) => `/api/run-log?${new URLSearchParams(to ? { from, to } : { from })}`;
    const summary = () => screen.findByRole("region", { name: "Summary" });

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"], now });
        window.localStorage.clear();
    });
    afterEach(() => {
        cleanup();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        window.location.hash = "";
    });

    it("goes to the last days, a day before and a chosen day", async () => {
        const user = userEvent.setup();
        const lastUrl = open("#/report?days=7");
        await summary();
        expect(screen.getByRole("button", { name: "Last 7 days" })).toHaveAttribute("aria-pressed", "true");
        expect(lastUrl()).toBe(query(local(17)));
        expect(screen.getByRole("button", { name: "Next day" })).toBeDisabled();
        expect(readSeen()).toEqual({});
        await user.click(screen.getByRole("button", { name: "Last 15 days" }));
        await summary();
        expect(window.location.hash).toBe("#/report?days=15");
        await user.click(screen.getByRole("button", { name: "Previous day" }));
        await summary();
        expect(window.location.hash).toBe("#/report?day=2026-12-22");
        expect(lastUrl()).toBe(query(local(22), local(23)));
        expect(screen.getByText(/The day runs from midnight to midnight/)).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Next day" }));
        expect(window.location.hash).toBe("#/report?day=2026-12-23");
        fireEvent.change(screen.getByLabelText("One day"), { target: { value: "2026-12-20" } });
        expect(window.location.hash).toBe("#/report?day=2026-12-20");
    });

    it("says when nothing ran on a day", async () => {
        open("#/report?day=2026-12-02", reportLog({ timeline: [], tasks: [], sessions: [], now: NOW }));
        expect(await screen.findByText("No run was recorded on this day.")).toBeInTheDocument();
    });
});
