import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/ui/App.jsx";
// Loaded up front, so the first test doesn't wait for the page's own chunk.
import "../../src/ui/pages/ReportPage.jsx";
import { readSeen } from "../../src/ui/morning.js";
import { stubApi } from "./fetch-mock.js";
import { at, needsYouDetail, NOW, reportLog, reportProjects, START } from "./report-fixture.js";

const config = vi.hoisted(() => ({ start: null }));
vi.mock("../../src/ui/run-config.js", () => ({
    REAL_RUN_PROJECTS: ["shelf", "desk"],
    get RUN_STARTED_AT() { return config.start; },
}));

const status = {
    harness: { state: "idle" }, working: null, next: null, waiting_todo: 0, needs_you: 1, last_merged_at: null,
    usage: { day: "2026-12-23", used: 7, limit: 50 },
};

function open(hash, changes = {}) {
    window.location.hash = hash;
    const fetchMock = stubApi({
        "GET /projects": reportProjects,
        "GET /projects/shelf/modules": [], "GET /projects/desk/modules": [], "GET /projects/old/modules": [],
        "GET /tasks": { todo: [], build: [], validation: [], in_pr: [], on_hold: [] },
        "GET /tasks/d": needsYouDetail("d", 2),
        "GET /status": status,
        "GET /health": null,
        "GET /run-log": reportLog(),
        ...changes,
    });
    render(<App />);
    return fetchMock;
}

const card = (name) => screen.findByRole("region", { name });
const urls = (mock) => mock.mock.calls.map(([url]) => url);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 9, 0) });
    config.start = START;
    window.localStorage.clear();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.location.hash = "";
});

describe("Morning report page", () => {
    it("shows the summary, the projects and what was built", async () => {
        const fetchMock = open("#/report");
        expect(await screen.findByRole("heading", { level: 1, name: "Good morning" })).toBeInTheDocument();
        const summary = await card("Summary");
        expect(summary).toHaveTextContent("3 subtasks merged, 1 needs you, and it stopped 2 times.");
        expect(await card("How they ended")).toHaveTextContent("Merged after more tries1");
        expect(within(await card("Projects")).getByRole("row", { name: /Desk ?Sonar: failed 1 25 min/ })).toBeInTheDocument();
        const gates = await card("Sonar quality gate");
        expect(gates).toHaveTextContent("1 of 2 passed");
        expect(within(gates).getByText("Not met")).toBeInTheDocument();
        expect(await card("Time per subtask")).toHaveTextContent("14 min on average");
        expect(await card("What went wrong")).toHaveTextContent("It stopped 2 times, 40 min in total");
        expect(within(await card("What was built")).getByRole("link", { name: "Card a" })).toHaveAttribute("href", "#/tasks/a");
        expect(within(await card("When did Tirion write code?")).getByRole("row", { name: /^Unplugged/ })).toBeInTheDocument();
        expect(screen.queryByRole("region", { name: "Harness status" })).toBeNull();
        expect(screen.getByRole("link", { name: "Morning report" })).toHaveAttribute("aria-current", "page");
        expect(urls(fetchMock)).toContain(`/api/run-log?from=${encodeURIComponent(START)}`);
    });

    it("reads the chart at one time with the keyboard and the mouse", async () => {
        open("#/report");
        const slider = await screen.findByRole("slider", { name: "Time in the chart" });
        expect(slider).toHaveAttribute("aria-valuetext", "End of the run");
        fireEvent.change(slider, { target: { value: "35" } });
        expect(slider.getAttribute("aria-valuetext")).toMatch(/, 2 merged$/);
        expect(screen.getByText("Latest: Card b")).toBeInTheDocument();
        fireEvent.blur(slider);
        expect(screen.queryByText("Latest: Card b")).toBeNull();
        slider.getBoundingClientRect = () => ({ left: 0, width: 200 });
        fireEvent.pointerMove(slider, { clientX: 400 });
        expect(slider.getAttribute("aria-valuetext")).toMatch(/, 3 merged$/);
        fireEvent.pointerLeave(slider);
        expect(slider).toHaveAttribute("aria-valuetext", "End of the run");
    });

    it("opens what needs you, the one that holds up the most first", async () => {
        const user = userEvent.setup();
        const log = reportLog();
        log.tasks.push({ ...log.tasks[3], task_id: "e", title: "Card e" });
        open("#/report", { "GET /run-log": log, "GET /tasks/e": needsYouDetail("e", 5) });
        const you = await card("Needs you");
        expect(await within(you).findByText("Reason of e.")).toBeInTheDocument();
        expect(within(you).getByText("5 later subtasks in this module")).toBeInTheDocument();
        await user.click(within(you).getByRole("button", { name: /Card d/ }));
        expect(within(you).getByText("Reason of d.")).toBeInTheDocument();
        expect(within(you).queryByText("Reason of e.")).toBeNull();
        const scroll = vi.fn();
        you.scrollIntoView = scroll;
        await user.click(screen.getByRole("button", { name: "Review 2 subtasks" }));
        expect(scroll).toHaveBeenCalled();
    });

    it("shows long lists in full on request", async () => {
        const user = userEvent.setup();
        const log = reportLog();
        const ids = [1, 2, 3, 4, 5, 6, 7].map((n) => `n${n}`);
        log.tasks = [
            ...ids.map((id) => ({ ...log.tasks[0], task_id: id, title: `Card ${id}` })),
            ...ids.map((id) => ({ ...log.tasks[3], task_id: `y${id}`, title: `Card y${id}` })),
        ];
        log.timeline[0].tasks = ids.map((id, index) => ({ task_id: id, title: `Card ${id}`, project_id: "shelf", outcome: "merged", at: at(index) }));
        const details = Object.fromEntries(ids.map((id) => [`GET /tasks/y${id}`, needsYouDetail(`y${id}`, 0)]));
        open("#/report", { "GET /run-log": log, ...details });
        await user.click(await screen.findByRole("button", { name: "Show 1 more" }));
        expect(screen.getByRole("link", { name: "Card n7" })).toBeInTheDocument();
        await user.click(await screen.findByRole("button", { name: "Show all 7" }));
        expect(screen.getByRole("button", { name: /Card yn7/ })).toBeInTheDocument();
    });

    it("says that nothing needs you and nothing went wrong", async () => {
        const log = reportLog({ tasks: [], sessions: [] });
        log.timeline = [{ ...log.timeline[0], tasks: [] }];
        open("#/report", { "GET /run-log": log, "GET /projects": [] });
        expect(await screen.findByText("Nothing needs you.")).toBeInTheDocument();
        expect(screen.getByText("The board recorded no stop, no extra try and no unfinished session.")).toBeInTheDocument();
        expect(screen.getAllByText("No subtask is merged yet.")).toHaveLength(2);
        expect(screen.getByText("No Tirion session was recorded.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /^Review/ })).toBeNull();
    });

    it("waits for the real run and shows the earlier tests on request", async () => {
        const user = userEvent.setup();
        config.start = null;
        const fetchMock = open("#/report");
        expect(await screen.findByText(/^Not started yet\./)).toBeInTheDocument();
        expect(urls(fetchMock).some((url) => url.startsWith("/api/run-log"))).toBe(false);
        await user.click(screen.getByRole("button", { name: "Earlier tests" }));
        expect(await card("Summary")).toBeInTheDocument();
        expect(readSeen()).toEqual({});
        await user.click(screen.getByRole("button", { name: "Real run" }));
        expect(await screen.findByText(/^Not started yet\./)).toBeInTheDocument();
    });

    it("says when nothing ran, and shows an error", async () => {
        const empty = reportLog({ timeline: [], tasks: [], sessions: [] });
        open("#/report", { "GET /run-log": empty });
        expect(await screen.findByText("Nothing has run since the real run started.")).toBeInTheDocument();
        cleanup();
        open("#/report?of=tests", { "GET /run-log": empty });
        expect(await screen.findByText("No earlier test is recorded.")).toBeInTheDocument();
        cleanup();
        open("#/report", { "GET /run-log": { __status: 500, body: { error: "Database is busy" } } });
        expect(await screen.findByText("Database is busy")).toBeInTheDocument();
    });
});

describe("Morning pop-up", () => {
    it("comes up on the first visit and leads to the report", async () => {
        const user = userEvent.setup();
        open("");
        const popup = await screen.findByRole("dialog", { name: "Good morning" });
        expect(popup).toHaveTextContent("3 subtasks merged, 1 needs you, and it stopped 2 times.");
        await user.click(within(popup).getByRole("button", { name: "Open the morning report" }));
        expect(window.location.hash).toBe("#/report");
        expect(await card("Summary")).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(readSeen().day).toBe("2026-12-23");
    });

    it("comes up once, also after Later", async () => {
        const user = userEvent.setup();
        open("");
        await user.click(await screen.findByRole("button", { name: "Later" }));
        expect(screen.queryByRole("dialog")).toBeNull();
        cleanup();
        open("");
        await screen.findByRole("heading", { name: "All projects" });
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("uses the browser's own modal where there is one", async () => {
        const showModal = vi.fn(function show() { this.setAttribute("open", ""); });
        const before = HTMLDialogElement.prototype.showModal;
        HTMLDialogElement.prototype.showModal = showModal;
        open("");
        await screen.findByRole("dialog", { name: "Good morning" });
        expect(showModal).toHaveBeenCalledTimes(1);
        HTMLDialogElement.prototype.showModal = before;
    });

    it("stays away when the report has nothing new", async () => {
        window.localStorage.setItem("batman-report-seen", JSON.stringify({ day: "2026-12-22", until: Date.parse(NOW) }));
        const fetchMock = open("");
        await waitFor(() => expect(urls(fetchMock).filter((url) => url.startsWith("/api/run-log")).length).toBeGreaterThan(1));
        await screen.findByRole("heading", { name: "All projects" });
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("stays away after the report was opened directly", async () => {
        open("#/report");
        await card("Summary");
        window.location.hash = "#/";
        await screen.findByRole("heading", { name: "All projects" });
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
