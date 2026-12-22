import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toInputValue } from "../../src/ui/run-start.js";
import RunLogPage from "../../src/ui/pages/RunLogPage.jsx";

const config = vi.hoisted(() => ({ start: null }));
vi.mock("../../src/ui/run-config.js", () => ({
    REAL_RUN_PROJECTS: ["p1"],
    get RUN_STARTED_AT() { return config.start; },
}));

const NOW = "2026-12-22T12:00:00.000Z";
const T0 = "2026-12-22T08:00:00.000Z";
const T1 = "2026-12-22T09:00:00.000Z";
const T2 = "2026-12-22T09:10:00.000Z";
const HOUR = 3600000;

const projects = [
    {
        id: "p1", name: "Shelfwise", state: "running", state_changed_at: null,
        gates: { integration: { status: "failed", checked_at: NOW, merges: 3, url: "https://sonar.example/p1", conditions: [{ metric: "coverage", actual: 70, threshold: 80, ok: false }] }, main: null },
    },
    {
        id: "p2", name: "Chairtime", state: "paused", state_changed_at: T1,
        gates: { integration: null, main: null },
    },
];

function sessionFixture(index) {
    return {
        session_id: `s${index}`, task_id: "t1", task_title: `Task ${index}`, project_id: "p1", attempt: 1,
        purpose: "write", model: null, started_at: T0, ended_at: T1, result: "completed",
        tokens: { input: 1000, cached: 500, output: 100, reasoning: 0 }, estimated_usd: null,
        actions: { read: 1, command: 1, edit: 1, other: 0 }, files_changed: 1,
        summary: index === 0 ? "Wrote the list" : null,
    };
}

function subtaskFixture(index) {
    return {
        task_id: `k${index}`, title: `Subtask ${index}`, module_title: null, project_id: "p1",
        started_at: T0, ended_at: T1, played_ms: HOUR * index, unplugged_ms: 0, attempt: 1, outcome: "merged",
    };
}

const runLog = {
    now: NOW,
    from: null,
    started_at: T0,
    totals: {
        played_ms: 2 * HOUR, unplugged_ms: 600000, stops: 1,
        longest: { ms: HOUR, started_at: T0, ended_at: T1 }, merged: 7, needs_you: 1,
    },
    timeline: [
        {
            kind: "work", started_at: T0, ended_at: T1, played_ms: HOUR,
            tasks: [{ task_id: "k1", title: "Subtask 1", project_id: "p1", outcome: "merged", at: T1 }],
            current: null,
        },
        {
            kind: "pause", code: "network", started_at: T1, ended_at: T2,
            during: { task_id: "k2", title: "Subtask 2", project_id: "p1" },
        },
        {
            kind: "work", started_at: T2, ended_at: null, played_ms: 600000,
            tasks: [{ task_id: "k2", title: "Subtask 2", project_id: "p1", outcome: "needs_you", at: T2 }],
            current: { task_id: "k3", title: "Subtask 3", project_id: "p1" },
        },
    ],
    projects: [
        { id: "p1", name: "Shelfwise", state: "running", state_changed_at: null, played_ms: 2 * HOUR, merged: 7, average_ms: 600000, first_try: 6, building: true },
        { id: "p2", name: "Chairtime", state: "paused", state_changed_at: T1, played_ms: 0, merged: 0, average_ms: null, first_try: null, building: false },
    ],
    tasks: [1, 2, 3, 4, 5, 6, 7].map(subtaskFixture),
    sessions: [0, 1, 2, 3, 4, 5, 6].map(sessionFixture),
};

function respond(payload) {
    return { ok: true, status: 200, json: async () => payload };
}

function fail(status, message) {
    return { ok: false, status, json: async () => ({ error: message }) };
}

function stubFetch({ log = runLog, logError = null } = {}) {
    const fetchMock = vi.fn(async (url) => {
        if (url.startsWith("/api/projects")) return respond(projects);
        if (logError) return fail(500, logError);
        return respond(log);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

async function renderPage() {
    render(<RunLogPage params={{}} />);
    return screen.findByRole("heading", { name: "Run log" });
}

beforeEach(() => {
    config.start = T0;
    window.location.hash = "";
    vi.useRealTimers();
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("RunLogPage", () => {
    it("shows Loading… first, then the totals, flow and tables from the API", async () => {
        stubFetch();
        render(<RunLogPage params={{}} />);
        expect(screen.getByText("Loading…")).toBeInTheDocument();
        const totals = await screen.findByRole("region", { name: "Totals" });
        expect(within(totals).getByText("2 h")).toBeInTheDocument();
        expect(within(totals).getByText("1 time")).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "What happened, from start to now" })).toBeInTheDocument();
        expect(screen.getByText("Now: running")).toBeInTheDocument();
        expect(screen.getByText("Building now: Subtask 3, Shelfwise.")).toBeInTheDocument();
    });

    it("shows the empty text when nothing has been recorded yet", async () => {
        stubFetch({ log: { ...runLog, started_at: null, timeline: [], tasks: [], sessions: [] } });
        const user = userEvent.setup();
        await renderPage();
        await user.click(screen.getByRole("button", { name: "Earlier tests" }));
        expect(await screen.findByText("Nothing recorded yet. The Run log starts with the first subtask that runs.")).toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "Totals" })).getByText("0 times")).toBeInTheDocument();
    });

    it("shows the API error message", async () => {
        stubFetch({ logError: "Board is down" });
        await renderPage();
        expect(await screen.findByRole("alert")).toHaveTextContent("Board is down");
    });

    it("asks for one project and for the earlier tests, and marks the chosen buttons", async () => {
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(await screen.findByRole("button", { name: "Shelfwise" }));
        await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining("project=p1"), expect.anything()));
        expect(screen.getByRole("button", { name: "Shelfwise" })).toHaveAttribute("aria-pressed", "true");
        await user.click(screen.getByRole("button", { name: "Earlier tests" }));
        await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining("to="), expect.anything()));
        expect(screen.getByRole("button", { name: "Earlier tests" })).toHaveAttribute("aria-pressed", "true");
    });

    it("shows five sessions and five subtasks first, then all of them on request", async () => {
        stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(await screen.findByRole("button", { name: "Show all 7 sessions" }));
        expect(screen.getByText("Task 6")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Show all 7 subtasks" }));
        expect(screen.getByText("Subtask 7")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Show fewer subtasks" })).toBeInTheDocument();
    });

    it("opens a session's details and shows Not recorded for a missing summary", async () => {
        stubFetch();
        const user = userEvent.setup();
        await renderPage();
        const [first, second] = await screen.findAllByRole("button", { name: "Details" });
        await user.click(first);
        expect(screen.getByText("Wrote the list")).toBeInTheDocument();
        await user.click(second);
        expect(screen.getAllByText(/Summary:/)[1].closest("p")).toHaveTextContent("Not recorded");
    });

    it("lists the conditions of a failed gate and says Not checked yet for a missing one", async () => {
        stubFetch();
        await renderPage();
        expect(await screen.findByText("coverage: 70, needs 80: not met")).toBeInTheDocument();
        expect(screen.getByText("Not checked yet")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Open in Sonar" })).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("sorts subtasks by longest played time and expands a flow item's subtasks", async () => {
        stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(await screen.findByRole("button", { name: "Longest first" }));
        expect(screen.getByRole("button", { name: "Longest first" })).toHaveAttribute("aria-pressed", "true");
        const toggle = screen.getAllByRole("button", { name: "Show 1 subtasks" })[0];
        await user.click(toggle);
        expect(screen.getByRole("button", { name: "Hide 1 subtasks" })).toHaveAttribute("aria-expanded", "true");
    });
});

describe("RunLogPage periods", () => {
    const START = "2026-12-22T09:05:00.000Z";
    const logRequests = (fetchMock) => fetchMock.mock.calls.map(([url]) => decodeURIComponent(url)).filter((url) => url.startsWith("/api/run-log"));

    it("shows zeros and Not started yet before the real run, and doesn't ask for the earlier runs", async () => {
        config.start = null;
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        expect(screen.getByText(/^Not started yet\./)).toBeInTheDocument();
        const values = [...screen.getByRole("region", { name: "Totals" }).querySelectorAll(".run-tile-value")].map((tile) => tile.textContent);
        expect(values).toEqual(["0 min", "0 min", "0 min", "0 times", "0 min", "0 subtasks"]);
        expect(screen.getByRole("button", { name: "Download run log" })).toBeDisabled();
        expect(logRequests(fetchMock)).toEqual([]);
        await user.click(screen.getByRole("button", { name: "Earlier tests" }));
        expect(await screen.findByText("Now: running")).toBeInTheDocument();
        expect(logRequests(fetchMock)).toEqual(["/api/run-log"]);
    });

    it("counts from the start of the real run, and shows what ran before it under Earlier tests", async () => {
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        expect(screen.getByRole("button", { name: "Real run" })).toHaveAttribute("aria-pressed", "true");
        await waitFor(() => expect(logRequests(fetchMock)).toEqual([`/api/run-log?from=${T0}`]));
        await user.click(screen.getByRole("button", { name: "Earlier tests" }));
        await waitFor(() => expect(logRequests(fetchMock).at(-1)).toBe(`/api/run-log?to=${T0}`));
    });

    it("counts only the run's own subtasks as needing you", async () => {
        stubFetch();
        await renderPage();
        await screen.findByText("7 subtasks");
        expect(screen.queryByText("1 need you")).not.toBeInTheDocument();
    });

    it("puts the real run's projects first and labels a project that is off", async () => {
        stubFetch();
        await renderPage();
        await screen.findByRole("button", { name: "Chairtime Off" });
        const group = screen.getByRole("group", { name: "Project" });
        expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(["All projects", "Shelfwise", "Chairtime Off"]);
    });

    it("counts from the time in the address", async () => {
        const fetchMock = stubFetch();
        render(<RunLogPage params={{ from: "2026-12-22T09:05:00Z" }} />);
        await screen.findByText("Now: running");
        expect(logRequests(fetchMock)).toEqual([`/api/run-log?from=${START}`]);
        expect(screen.getByLabelText("Count from")).toHaveValue(toInputValue(START));
    });

    it("counts from a typed time, puts it in the address, and goes back to the real run", async () => {
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(screen.getByRole("button", { name: "From a time" }));
        fireEvent.change(screen.getByLabelText("Count from"), { target: { value: toInputValue(START) } });
        await user.click(screen.getByRole("button", { name: "Show" }));
        await waitFor(() => expect(logRequests(fetchMock).at(-1)).toBe(`/api/run-log?from=${START}`));
        expect(window.location.hash).toContain("from=2026-12-22T09%3A05");
        await user.click(screen.getByRole("button", { name: "Clear" }));
        await waitFor(() => expect(logRequests(fetchMock).at(-1)).toBe(`/api/run-log?from=${T0}`));
        expect(window.location.hash).toBe("#/run-log");
    });

    it("ignores a time that isn't a date, and says when nothing has run since the time", async () => {
        const fetchMock = stubFetch({ log: { ...runLog, started_at: null, timeline: [] } });
        render(<RunLogPage params={{ from: "soon" }} />);
        await waitFor(() => expect(logRequests(fetchMock)).toEqual([`/api/run-log?from=${T0}`]));
        expect(await screen.findByText(/^Nothing has run since /)).toBeInTheDocument();
    });
});

describe("Download run log", () => {
    const saved = [];

    beforeEach(() => {
        saved.length = 0;
        vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => { saved.push({ blob }); return "blob:log"; });
        vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() { saved.at(-1).name = this.download; });
    });

    afterEach(() => vi.restoreAllMocks());

    it("saves the totals, every stop and every card as text a person can read", async () => {
        const odd = { ...subtaskFixture(9), title: "Odd | title", ended_at: null, outcome: "building", attempt: 2 };
        stubFetch({ log: { ...runLog, tasks: [odd, ...runLog.tasks] } });
        const user = userEvent.setup();
        await renderPage();
        await screen.findByText("Now: running");
        await user.click(screen.getByRole("button", { name: "Download run log" }));
        expect(saved[0].name).toMatch(/^batman-run-log-2026-12-\d\d-\d{4}\.md$/);
        const text = await saved[0].blob.text();
        expect(text).toContain("- Period: Real run, from 22 Dec 2026");
        expect(text).toContain("- Projects: All projects");
        expect(text).toContain("- Played: 2 h (");
        expect(text).toContain("- Plug and play count: 1 time (it stopped and continued)");
        expect(text).toMatch(/- 22 Dec 2026, \S+ to 22 Dec 2026, \S+: Unplugged for 10 min: connection lost\n {4}It stopped during "Subtask 2" \(Shelfwise\)\./);
        expect(text).toMatch(/to still going: Continued, and played for 10 min so far/);
        expect(text).toContain("## Cards (8)");
        expect(text).toMatch(/\| Subtask 7 \| Shelfwise \| 22 Dec 2026, \S+ \| 22 Dec 2026, \S+ \| 7 h \| 1 \| Merged \|/);
        expect(text).toMatch(/\| Odd \\\| title \| Shelfwise \| 22 Dec 2026, \S+ \| Now \| 9 h \| 2 \| Building \|/);
    });

    it("saves the same data as JSON for the chosen project", async () => {
        stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(await screen.findByRole("button", { name: "Shelfwise" }));
        await screen.findByText("Now: running");
        await user.click(screen.getByRole("button", { name: "As JSON" }));
        expect(saved[0].name).toMatch(/\.json$/);
        const body = JSON.parse(await saved[0].blob.text());
        expect(body).toMatchObject({ project: "Shelfwise", started_at: T0, totals: { stops: 1, merged: 7 } });
        expect(body.timeline).toHaveLength(3);
        expect(body.tasks).toHaveLength(7);
    });
});
