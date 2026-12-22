import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/ui/App.jsx";
import { fixtures, stubApi } from "./fetch-mock.js";

const config = vi.hoisted(() => ({ start: null }));
vi.mock("../../src/ui/run-config.js", () => ({
    REAL_RUN_PROJECTS: ["desk"],
    get RUN_STARTED_AT() { return config.start; },
}));

const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();

const working = {
    harness: { state: "working", code: null, resume_at: null, since: null, last_seen_at: null },
    working: {
        task_id: "t9", title: "First subtask", project_id: "shelf", project_name: "Alpha Shop",
        module_title: "Module three", column: "build", stage_entered_at: minutesAgo(7), tirion: true,
    },
    next: { task_id: "n1", title: "Second subtask", project_id: "chair", project_name: "Gamma Clinic", module_title: "Module two" },
    waiting_todo: 6,
    needs_you: 1,
    last_merged_at: null,
    usage: { day: "2026-12-22", used: 7, limit: 50 },
};

const runLog = {
    now: minutesAgo(0), from: null, started_at: minutesAgo(600),
    totals: {
        played_ms: ((9 * 60) + 5) * 60000, unplugged_ms: 40 * 60000, stops: 3,
        longest: null, merged: 2, needs_you: 1,
    },
    timeline: [], projects: [], tasks: [], sessions: [],
};

function routes(overrides = {}) {
    return {
        "GET /projects": fixtures.projects,
        "GET /projects/shelf/modules": fixtures.modules.shelf,
        "GET /projects/desk/modules": fixtures.modules.desk,
        "GET /tasks": fixtures.tasks,
        "GET /status": working,
        "GET /health": { healthy: true, failures: [], checked_at: minutesAgo(1) },
        "GET /run-log": runLog,
        ...overrides,
    };
}

describe("App shell", () => {
    beforeEach(() => {
        window.location.hash = "";
        config.start = minutesAgo(600);
    });

    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        window.location.hash = "";
    });

    it("shows the header with the projects, the run log and the runs used", async () => {
        stubApi(routes());
        render(<App />);
        const nav = screen.getByRole("navigation", { name: "Main" });
        expect(within(nav).getByRole("link", { name: "All projects" })).toHaveAttribute("aria-current", "page");
        expect(await within(nav).findByRole("link", { name: "Alpha Shop" })).toHaveAttribute("href", "#/projects/shelf");
        expect(await within(nav).findByRole("link", { name: "Beta Desk Off" })).toHaveAttribute("href", "#/projects/desk");
        expect(within(nav).getByRole("link", { name: "Run log" })).toHaveAttribute("href", "#/run-log");
        expect(screen.getByRole("link", { name: "New module" })).toHaveAttribute("href", "#/new-module");
        expect(screen.getByText("runs used today", { exact: false })).toHaveTextContent("7 of 50 runs used today");
        expect(await screen.findByRole("heading", { name: "All projects", level: 1 })).toBeInTheDocument();
    });

    it("says what is working, the plug and play count and what is next", async () => {
        stubApi(routes());
        render(<App />);
        const bar = screen.getByRole("region", { name: "Harness status" });
        expect(await within(bar).findByText("First subtask")).toBeInTheDocument();
        expect(within(bar).getByText("Alpha Shop, Module three. In Build for 7 min. Tirion is writing the code.")).toBeInTheDocument();
        expect(within(bar).queryByText("Next: Second subtask, on Gamma Clinic")).toBeNull();
        expect(await within(bar).findByText("3 times")).toBeInTheDocument();
        expect(within(bar).getByText("Played 9 h 5 min, unplugged 40 min, waiting 15 min.")).toBeInTheDocument();
        expect(within(bar).getByText("Gamma Clinic, Module two: Second subtask")).toBeInTheDocument();
        expect(within(bar).getByText("6 subtasks waiting in To Do")).toBeInTheDocument();
    });

    it("counts from the start of the real run and says so", async () => {
        const fetchMock = stubApi(routes());
        render(<App />);
        const bar = screen.getByRole("region", { name: "Harness status" });
        expect(await within(bar).findByText(/^Counted from /)).toBeInTheDocument();
        expect(JSON.stringify(fetchMock.mock.calls)).toContain("/run-log?from=");
    });

    it("says every project is off when all are switched off and nothing runs", async () => {
        const paused = fixtures.projects.map((project) => ({ ...project, state: "paused" }));
        stubApi(routes({ "GET /projects": paused, "GET /status": { ...working, working: null, next: null } }));
        render(<App />);
        const bar = screen.getByRole("region", { name: "Harness status" });
        expect(await within(bar).findByText("Every project is off")).toBeInTheDocument();
        expect(within(bar).getByText("Nothing starts until you switch a project on.")).toBeInTheDocument();
    });

    it("shows zero and Not started yet before the real run, without asking for the earlier runs", async () => {
        config.start = null;
        const fetchMock = stubApi(routes());
        render(<App />);
        await screen.findByText("First subtask");
        const block = screen.getByRole("region", { name: "Plug and play count" });
        expect(within(block).getByText("0 times")).toBeInTheDocument();
        expect(within(block).getByText("Not started yet.")).toBeInTheDocument();
        expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("/run-log");
    });

    it("shows zero from the start time until the first subtask runs", async () => {
        stubApi(routes({ "GET /run-log": { ...runLog, started_at: null } }));
        render(<App />);
        expect(await screen.findByText(/^Counted from .* Nothing has run since\.$/)).toBeInTheDocument();
        expect(screen.getByText("0 times")).toBeInTheDocument();
    });

    it("puts the real run's projects first and labels a project that is off, which stays a link", async () => {
        config.start = null;
        const [shelf, desk] = fixtures.projects;
        stubApi(routes({ "GET /projects": [{ ...shelf, state: "paused" }, { ...shelf, id: "extra", name: "Extra" }, desk] }));
        render(<App />);
        const nav = screen.getByRole("navigation", { name: "Main" });
        await within(nav).findByRole("link", { name: "Beta Desk" });
        const names = within(nav).getAllByRole("link").map((link) => link.textContent);
        expect(names).toEqual(["All projects", "Beta Desk", "Extra", "Alpha Shop Off", "Run log"]);
        expect(within(nav).getByRole("link", { name: "Alpha Shop Off" })).toHaveAttribute("href", "#/projects/shelf");
    });

    it("shows the status error when the status cannot be read", async () => {
        stubApi(routes({ "GET /status": { __status: 500, body: { error: "Status is down" } } }));
        render(<App />);
        expect(await screen.findByText("Status is down")).toBeInTheDocument();
    });

    it("says the harness has not connected yet", async () => {
        stubApi(routes({ "GET /status": { ...working, harness: { state: "unknown" }, working: null } }));
        render(<App />);
        expect(await screen.findByText("The harness hasn't connected yet")).toBeInTheDocument();
    });

    it("names the project in the health banner and keeps the harness-wide line", async () => {
        stubApi(routes({
            "GET /health": {
                healthy: false,
                checked_at: minutesAgo(1),
                failures: [
                    { service: "github", status: 401, project: "shelf" },
                    { service: "sonar", status: "timeout" },
                ],
            },
        }));
        render(<App />);
        expect(await screen.findByText("Alpha Shop isn't getting new cards: GitHub (HTTP 401).")).toBeInTheDocument();
        expect(screen.getByText("The harness is not claiming new cards: Sonar (timeout).")).toBeInTheDocument();
    });

    it("says the machine is almost out of disk space in the harness line", async () => {
        stubApi(routes({
            "GET /health": { healthy: false, checked_at: minutesAgo(1), failures: [{ service: "disk", status: "low_space" }] },
        }));
        render(<App />);
        expect(await screen.findByText("The harness is not claiming new cards: the machine is almost out of disk space.")).toBeInTheDocument();
    });

    it("keeps the project id in the banner when the project is not loaded", async () => {
        stubApi(routes({
            "GET /projects": [],
            "GET /health": { healthy: false, failures: [{ service: "github", status: 500, project: "ghost" }] },
        }));
        render(<App />);
        expect(await screen.findByText("ghost isn't getting new cards: GitHub (HTTP 500).")).toBeInTheDocument();
    });

    it("has no board key button in the header, and the key dialog stays closed until a write is refused", async () => {
        stubApi(routes());
        render(<App />);
        await screen.findByRole("heading", { name: "All projects", level: 1 });
        expect(screen.queryByRole("button", { name: "Board key" })).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: "Board key" })).not.toBeInTheDocument();
    });

    it("saves a key entered in the dialog that opens after a refused write", async () => {
        const user = userEvent.setup();
        stubApi(routes());
        render(<App />);
        await screen.findByRole("heading", { name: "All projects", level: 1 });
        window.dispatchEvent(new Event("batman:key-needed"));
        const dialog = await screen.findByRole("dialog", { name: "Board key" });
        expect(within(dialog).getByText("Changes need the board key. It stays in this browser.")).toBeInTheDocument();
        await user.type(within(dialog).getByLabelText("Board key", { selector: "input" }), "abc");
        await user.click(within(dialog).getByRole("button", { name: "Save" }));
        expect(window.localStorage.getItem("batman-board-key")).toBe("abc");
        expect(screen.queryByRole("dialog", { name: "Board key" })).not.toBeInTheDocument();
    });

    it("opens the key dialog when a write is refused for its key", async () => {
        stubApi(routes());
        render(<App />);
        await screen.findByRole("heading", { name: "All projects", level: 1 });
        window.dispatchEvent(new Event("batman:key-needed"));
        expect(await screen.findByRole("dialog", { name: "Board key" })).toBeInTheDocument();
    });

    it("marks the project page as current when a project is open", async () => {
        window.location.hash = "#/projects/shelf";
        stubApi(routes());
        render(<App />);
        await waitFor(() => expect(screen.getByRole("link", { name: "Alpha Shop" })).toHaveAttribute("aria-current", "page"));
        expect(screen.getByRole("link", { name: "All projects" })).not.toHaveAttribute("aria-current");
    });
});
