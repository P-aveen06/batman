import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BoardPage from "../../src/ui/pages/BoardPage.jsx";

const json = (body, status = 200) => () => Response.json(body, { status });
const project = { id: "p1", name: "Project One", repo: "owner/repo-one", state: "running" };
const card = (overrides) => ({
    id: "x", title: "Card", column: "todo", run_status: "idle", module_id: null, module_position: null, position: 1,
    attempt: 0, retry_limit: 3, merged_at: null, blocker: null, needs_you_reason: null, pr_url: null, autopilot: true,
    ...overrides,
});
const tasks = {
    todo: [
        card({ id: "t1", title: "Plain task", position: 1 }),
        card({ id: "t2", title: "Manual task", position: 2, autopilot: false }),
    ],
    build: [card({ id: "t3", title: "Writing task", column: "build", run_status: "running", attempt: 1, position: 1, autopilot: false })],
    validation: [],
    in_pr: [card({ id: "t4", title: "Merged task", column: "in_pr", run_status: "done", merged_at: "2026-12-01T00:00:00Z", position: 1 })],
    on_hold: [],
};

let fetchMock;
let autopilotReply;

function mockApi() {
    autopilotReply = { changed: 2 };
    const routes = {
        "/api/projects": json([project]),
        "/api/projects/p1/modules": json([]),
        "/api/tasks?project=p1": json(tasks),
        "/api/status": json({ next: null }),
        "POST /api/projects/p1/autopilot": () => (typeof autopilotReply === "function" ? autopilotReply() : json(autopilotReply)()),
    };
    fetchMock = vi.fn(async (url, options = {}) => {
        const key = `${options.method ?? "GET"} ${url}`;
        const handler = routes[key] ?? routes[url];
        return handler ? handler() : Response.json({ error: `No route ${url}` }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => {
    mockApi();
    window.localStorage.setItem("batman-board-key", "k");
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
});

const renderPage = () => render(<BoardPage params={{ project: "p1" }} />);
const autopilotCalls = () => fetchMock.mock.calls.filter(([url]) => url === "/api/projects/p1/autopilot");
const selectButton = () => screen.getByRole("button", { name: "Select cards" });

async function pickCards(user, names) {
    await user.click(selectButton());
    for (const name of names) await user.click(screen.getByRole("checkbox", { name: `Select ${name}` }));
}

describe("board autopilot", () => {
    it("says Autopilot off on open cards that have it off, and not on merged ones", async () => {
        renderPage();
        const manual = await screen.findByRole("link", { name: "Manual task" });
        expect(manual.closest("article")).toHaveTextContent("Autopilot off");
        expect(screen.getByRole("link", { name: "Plain task" }).closest("article")).not.toHaveTextContent("Autopilot off");
        expect(screen.getByRole("link", { name: "Merged task" }).closest("article")).not.toHaveTextContent("Autopilot off");
    });

    it("shows checkboxes only on open cards in select mode, and the toggle is pressed", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
        expect(selectButton()).toHaveAttribute("aria-pressed", "false");
        await user.click(selectButton());
        expect(selectButton()).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByRole("checkbox", { name: "Select Plain task" })).toBeInTheDocument();
        expect(screen.getByRole("checkbox", { name: "Select Writing task" })).toBeInTheDocument();
        expect(screen.queryByRole("checkbox", { name: "Select Merged task" })).not.toBeInTheDocument();
    });

    it("keeps the count and disables turning on while nothing is picked", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await user.click(selectButton());
        const bar = screen.getByRole("region", { name: "Selected cards" });
        expect(within(bar).getByText("0 selected")).toBeInTheDocument();
        expect(within(bar).getByRole("button", { name: "Turn Autopilot on" })).toBeDisabled();
        expect(within(bar).getByRole("button", { name: "Turn Autopilot off" })).toBeDisabled();
        await user.click(screen.getByRole("checkbox", { name: "Select Plain task" }));
        expect(within(bar).getByText("1 selected")).toBeInTheDocument();
        expect(within(bar).getByRole("button", { name: "Turn Autopilot on" })).toBeEnabled();
    });

    it("turns Autopilot on for the picked cards, reports the count, and clears the picks", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await pickCards(user, ["Plain task", "Manual task"]);
        await user.click(screen.getByRole("button", { name: "Turn Autopilot on" }));
        expect(await screen.findByText("Autopilot turned on for 2 subtasks.")).toBeInTheDocument();
        expect(screen.getByText("Autopilot turned on for 2 subtasks.")).toHaveAttribute("role", "status");
        expect(JSON.parse(autopilotCalls()[0][1].body)).toEqual({ autopilot: true, task_ids: ["t1", "t2"] });
        expect(autopilotCalls()[0][1].headers.Authorization).toBe("Bearer k");
        expect(screen.getByText("0 selected")).toBeInTheDocument();
    });

    it("turns Autopilot off, and says so when nothing needed a change", async () => {
        const user = userEvent.setup();
        autopilotReply = { changed: 0 };
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await pickCards(user, ["Plain task"]);
        await user.click(screen.getByRole("button", { name: "Turn Autopilot off" }));
        expect(await screen.findByText("No subtask needed a change.")).toBeInTheDocument();
        expect(JSON.parse(autopilotCalls()[0][1].body)).toEqual({ autopilot: false, task_ids: ["t1"] });
    });

    it("shows the error when the save fails and keeps the picks", async () => {
        const user = userEvent.setup();
        autopilotReply = () => json({ error: "Unknown subtask" }, 400)();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await pickCards(user, ["Plain task"]);
        await user.click(screen.getByRole("button", { name: "Turn Autopilot on" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Unknown subtask");
        expect(screen.getByText("1 selected")).toBeInTheDocument();
    });

    it("adds only the visible open cards with Select all shown", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await user.click(selectButton());
        await user.type(screen.getByRole("searchbox"), "Manual");
        await user.click(screen.getByRole("button", { name: "Select all shown" }));
        expect(screen.getByText("1 selected")).toBeInTheDocument();
        await user.clear(screen.getByRole("searchbox"));
        expect(screen.getByRole("checkbox", { name: "Select Manual task" })).toBeChecked();
        expect(screen.getByRole("checkbox", { name: "Select Plain task" })).not.toBeChecked();
    });

    it("keeps the picks when the filter changes, and Done leaves select mode and clears them", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await pickCards(user, ["Plain task"]);
        await user.type(screen.getByRole("searchbox"), "zzz");
        await user.clear(screen.getByRole("searchbox"));
        expect(screen.getByRole("checkbox", { name: "Select Plain task" })).toBeChecked();
        await user.click(screen.getByRole("button", { name: "Done" }));
        expect(screen.queryByRole("region", { name: "Selected cards" })).not.toBeInTheDocument();
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
        expect(selectButton()).toHaveAttribute("aria-pressed", "false");
    });

    it("clicking the checkbox toggles the pick and does not open the card", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await pickCards(user, ["Plain task"]);
        await user.click(screen.getByRole("checkbox", { name: "Select Plain task" }));
        expect(screen.getByRole("checkbox", { name: "Select Plain task" })).not.toBeChecked();
        expect(screen.getByText("0 selected")).toBeInTheDocument();
    });
});

describe("card checkbox", () => {
    it("keeps presses on the checkbox from reaching a parent handler", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await user.click(selectButton());
        const checkbox = screen.getByRole("checkbox", { name: "Select Plain task" });
        const reached = vi.fn();
        const events = ["pointerdown", "mousedown", "touchstart", "keydown"];
        for (const type of events) document.addEventListener(type, reached);
        try {
            fireEvent.pointerDown(checkbox);
            fireEvent.mouseDown(checkbox);
            fireEvent.touchStart(checkbox);
            fireEvent.keyDown(checkbox, { key: "a" });
            expect(reached).not.toHaveBeenCalled();
        } finally {
            for (const type of events) document.removeEventListener(type, reached);
        }
    });

    it("leaves the wrapper as a plain element with no role or tab stop", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Plain task" });
        await user.click(selectButton());
        const wrapper = screen.getByRole("checkbox", { name: "Select Plain task" }).parentElement;
        expect(wrapper).toHaveClass("board-card-select");
        expect(wrapper).not.toHaveAttribute("role");
        expect(wrapper).not.toHaveAttribute("tabindex");
    });
});
