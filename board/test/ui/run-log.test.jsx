import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRunStart, saveRunStart, toInputValue } from "../../src/ui/run-start.js";
import RunLogPage from "../../src/ui/pages/RunLogPage.jsx";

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
    window.localStorage.clear();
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
        await renderPage();
        expect(await screen.findByText("Nothing recorded yet. The Run log starts with the first subtask that runs.")).toBeInTheDocument();
        expect(screen.queryByRole("region", { name: "Totals" })).not.toBeInTheDocument();
    });

    it("shows the API error message", async () => {
        stubFetch({ logError: "Board is down" });
        await renderPage();
        expect(await screen.findByRole("alert")).toHaveTextContent("Board is down");
    });

    it("asks for one project and the Today range, and marks the chosen buttons", async () => {
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(await screen.findByRole("button", { name: "Shelfwise" }));
        await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining("project=p1"), expect.anything()));
        expect(screen.getByRole("button", { name: "Shelfwise" })).toHaveAttribute("aria-pressed", "true");
        await user.click(screen.getByRole("button", { name: "Today" }));
        await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining("from="), expect.anything()));
        expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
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

describe("RunLogPage from a chosen time", () => {
    const START = "2026-12-22T09:05:00.000Z";
    const lastRequest = (fetchMock) => decodeURIComponent(fetchMock.mock.calls.filter(([url]) => url.startsWith("/api/run-log")).at(-1)[0]);

    it("counts from the time in the address and remembers it", async () => {
        const fetchMock = stubFetch();
        render(<RunLogPage params={{ from: "2026-12-22T09:05:00Z" }} />);
        await screen.findByRole("region", { name: "Totals" });
        expect(lastRequest(fetchMock)).toBe(`/api/run-log?from=${START}`);
        expect(readRunStart()).toBe(START);
        expect(screen.getByLabelText("Count from")).toHaveValue(toInputValue(START));
    });

    it("counts from a typed time, puts it in the address, and clears it again", async () => {
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(screen.getByRole("button", { name: "From a time" }));
        fireEvent.change(screen.getByLabelText("Count from"), { target: { value: toInputValue(START) } });
        await user.click(screen.getByRole("button", { name: "Show" }));
        await waitFor(() => expect(lastRequest(fetchMock)).toBe(`/api/run-log?from=${START}`));
        expect(window.location.hash).toContain("from=2026-12-22T09%3A05");
        await user.click(screen.getByRole("button", { name: "Clear" }));
        await waitFor(() => expect(lastRequest(fetchMock)).toBe("/api/run-log"));
        expect(readRunStart()).toBeNull();
        expect(window.location.hash).toBe("#/run-log");
    });

    it("still shows everything recorded when asked, without forgetting the time", async () => {
        saveRunStart(START);
        const fetchMock = stubFetch();
        const user = userEvent.setup();
        await renderPage();
        await user.click(screen.getByRole("button", { name: "Since the start" }));
        await waitFor(() => expect(lastRequest(fetchMock)).toBe("/api/run-log"));
        expect(readRunStart()).toBe(START);
    });

    it("ignores a time that isn't a date, and says when nothing has run since the time", async () => {
        const fetchMock = stubFetch({ log: { ...runLog, started_at: null, timeline: [] } });
        render(<RunLogPage params={{ from: "soon" }} />);
        await waitFor(() => expect(lastRequest(fetchMock)).toBe("/api/run-log"));
        cleanup();
        saveRunStart(START);
        await renderPage();
        expect(await screen.findByText(/^Nothing has run since /)).toBeInTheDocument();
    });

    it("works when the browser blocks storage", () => {
        const blocked = () => { throw new Error("blocked"); };
        vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
        expect(() => saveRunStart(START)).not.toThrow();
        expect(readRunStart()).toBeNull();
    });
});
