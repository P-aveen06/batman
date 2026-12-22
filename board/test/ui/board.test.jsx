import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BoardPage from "../../src/ui/pages/BoardPage.jsx";
import { useBoard } from "../../src/ui/use-board.js";

const json = (body, status = 200) => () => Response.json(body, { status });
const project = { id: "p1", name: "Project One", repo: "owner/repo-one", state: "running" };
const modules = [
    { id: "m1", title: "Alpha", position: 1, status: "in_progress", merged: 2, total: 4, waiting_for: [], tasks: [] },
    { id: "m2", title: "Beta", position: 2, status: "needs_you", merged: 0, total: 2, waiting_for: [], tasks: [] },
    {
        id: "m3", title: "Gamma", position: 3, status: "waiting", merged: 0, total: 2,
        waiting_for: [{ key: "alpha", title: "Alpha" }], tasks: [],
    },
];
const card = (overrides) => ({
    id: "x", title: "Card", column: "todo", run_status: "idle", module_id: "m1", module_position: 1, position: 1,
    attempt: 0, retry_limit: 3, merged_at: null, blocker: null, needs_you_reason: null, pr_url: null, ...overrides,
});
const merged = Array.from({ length: 12 }, (_, index) => card({
    id: `merged${index}`, title: `Merged card ${index}`, column: "in_pr", run_status: "done", position: index + 1,
    merged_at: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00Z`, module_id: null, module_position: null,
}));
const tasks = {
    todo: [
        card({ id: "t1", title: "Waiting task", module_id: "m3", module_position: 1, position: 1 }),
        card({ id: "t2", title: "Next task", module_position: 2, position: 2 }),
    ],
    build: [card({ id: "t3", title: "Writing task", column: "build", run_status: "running", attempt: 1, position: 1 })],
    validation: [],
    in_pr: merged,
    on_hold: [card({
        id: "t4", title: "Blocked task", column: "on_hold", run_status: "needs_you", module_position: 2,
        blocker: { code: "question", detail: "Which page?" }, needs_you_reason: "Which page?", position: 1,
    })],
};
const status = { next: { task_id: "t2", title: "Next task", project_id: "p1", project_name: "Project One" } };

let routes;
let fetchMock;

function mockApi(overrides = {}) {
    routes = {
        "/api/projects": json([project]),
        "/api/projects/p1/modules": json(modules),
        "/api/tasks?project=p1": json(tasks),
        "/api/status": json(status),
        ...overrides,
    };
    fetchMock = vi.fn(async (url, options = {}) => {
        const key = `${options.method ?? "GET"} ${url}`;
        const handler = routes[key] ?? routes[url];
        return handler ? handler() : Response.json({ error: `No route ${url}` }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => mockApi());

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const renderPage = () => render(<BoardPage params={{ project: "p1" }} />);
const column = (name) => screen.getByRole("heading", { level: 2, name }).closest(".kanban-column");

describe("BoardPage", () => {
    it("shows loading text until the tasks arrive", () => {
        renderPage();
        expect(screen.getByText("Loading…")).toBeInTheDocument();
    });

    it("shows the five columns with their captions and counts", async () => {
        renderPage();
        expect(await screen.findByRole("heading", { level: 2, name: "To Do" })).toBeInTheDocument();
        for (const caption of ["Waits its turn", "Plans and writes the code", "Runs tests and the Sonar gate",
            "Merges into the integration branch", "Put on hold, or out of tries"]) {
            expect(screen.getByText(caption)).toBeInTheDocument();
        }
        expect(within(column("To Do")).getByText("2")).toBeInTheDocument();
        expect(within(column("Code Validation")).getByText("Nothing is being checked right now.")).toBeInTheDocument();
    });

    it("shows the tags in the Build and Code Validation columns, with Omega Agent in both", async () => {
        renderPage();
        await screen.findByRole("heading", { level: 2, name: "Build" });
        const buildTags = within(column("Build")).getAllByRole("listitem");
        expect(buildTags.map((tag) => tag.textContent)).toEqual(["Tirion CLI", "Omega Agent"]);
        expect(within(column("Build")).getByText("Tirion CLI")).toHaveClass("board-column-tool");
        const validationTags = within(column("Code Validation")).getAllByRole("listitem");
        expect(validationTags.map((tag) => tag.textContent)).toEqual(["Sonar", "Omega Agent"]);
        expect(within(column("Code Validation")).getByText("Sonar")).toHaveClass("board-column-tool");
        expect(screen.getAllByText("Tirion CLI")).toHaveLength(1);
        expect(screen.getAllByText("Sonar")).toHaveLength(1);
        expect(screen.getAllByText("Omega Agent")).toHaveLength(2);
    });

    it("links each card to its task page and labels it", async () => {
        renderPage();
        const next = await screen.findByRole("link", { name: "Next task" });
        expect(next).toHaveAttribute("href", "#/tasks/t2");
        expect(within(column("To Do")).getByText("Next up")).toBeInTheDocument();
        expect(within(column("To Do")).getByText("Waits for Alpha")).toBeInTheDocument();
        expect(within(column("Build")).getByText("Writing the code")).toBeInTheDocument();
        expect(within(column("Build")).getByText("Try 1 of 3")).toBeInTheDocument();
        expect(next.closest("article")).toHaveTextContent("Alpha, 2 of 4");
    });

    it("shows the reason and the needs-you chip on a card that needs you", async () => {
        renderPage();
        const blocked = await screen.findByRole("link", { name: "Blocked task" });
        const cardBox = blocked.closest("article");
        expect(within(cardBox).getByText("Which page?", { selector: ".board-card-reason" })).toBeInTheDocument();
        expect(within(cardBox).getByText("Needs you")).toBeInTheDocument();
        expect(cardBox).toHaveClass("board-card-needs-you");
    });

    it("shows the newest merged cards in In PR and how many more are merged", async () => {
        renderPage();
        await screen.findByRole("link", { name: "Merged card 11" });
        expect(within(column("In PR")).getAllByText("Merged")).toHaveLength(10);
        expect(screen.queryByRole("link", { name: "Merged card 0" })).not.toBeInTheDocument();
        expect(screen.getByText("2 more merged")).toBeInTheDocument();
    });

    it("filters by search text in the title or reason", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Next task" });
        await user.type(screen.getByRole("searchbox", { name: "Search" }), "which");
        expect(screen.getByRole("link", { name: "Blocked task" })).toBeInTheDocument();
        expect(screen.queryByRole("link", { name: "Next task" })).not.toBeInTheDocument();
    });

    it("filters by module", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("link", { name: "Next task" });
        await user.selectOptions(screen.getByRole("combobox", { name: "Module" }), "m3");
        expect(screen.getByRole("link", { name: "Waiting task" })).toBeInTheDocument();
        expect(screen.queryByRole("link", { name: "Next task" })).not.toBeInTheDocument();
    });

    it("shows only cards that need you when the toggle is on", async () => {
        const user = userEvent.setup();
        renderPage();
        const toggle = await screen.findByRole("button", { name: "Needs you (1)" });
        expect(toggle).toHaveAttribute("aria-pressed", "false");
        await user.click(toggle);
        expect(toggle).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByRole("link", { name: "Blocked task" })).toBeInTheDocument();
        expect(screen.queryByRole("link", { name: "Next task" })).not.toBeInTheDocument();
    });

    it("says when the project is off", async () => {
        mockApi({ "/api/projects": json([{ ...project, state: "paused" }]) });
        renderPage();
        expect(await screen.findByText("This project is off, so nothing starts by itself.")).toBeInTheDocument();
    });

    it("says the project is missing when no project has the id", async () => {
        mockApi({ "/api/projects": json([]) });
        renderPage();
        expect(await screen.findByText("No project has this id.")).toBeInTheDocument();
    });

    it("shows the API error when the tasks cannot load", async () => {
        mockApi({ "/api/tasks?project=p1": json({ error: "Tasks are down" }, 500) });
        renderPage();
        expect(await screen.findByRole("alert")).toHaveTextContent("Tasks are down");
    });
});

describe("useBoard", () => {
    it("moves a card to another column without sending a position", async () => {
        mockApi({
            "POST /api/tasks/t2/move": json({ ...card({ id: "t2", title: "Next task", column: "build", position: 2 }) }),
        });
        const { result } = renderHook(() => useBoard("p1"));
        await waitFor(() => expect(result.current.cards.length).toBeGreaterThan(0));
        await act(() => result.current.move("t2", "build"));
        const moveCall = fetchMock.mock.calls.find(([url]) => url === "/api/tasks/t2/move");
        expect(JSON.parse(moveCall[1].body)).toEqual({ to: "build" });
        expect(result.current.cards.find(({ id }) => id === "t2")).toMatchObject({ status: "build" });
        expect(result.current.error).toBeNull();
    });

    it("keeps the card where it was and shows the error when the move is refused", async () => {
        mockApi({
            "POST /api/tasks/t2/move": json({ error: "Cannot move from To Do to In PR" }, 409),
        });
        const { result } = renderHook(() => useBoard("p1"));
        await waitFor(() => expect(result.current.cards.length).toBeGreaterThan(0));
        await act(() => result.current.move("t2", "in_pr"));
        expect(result.current.error).toBe("Cannot move from To Do to In PR");
        expect(result.current.cards.find(({ id }) => id === "t2")).toMatchObject({ status: "todo" });
        act(() => result.current.dismissError());
        expect(result.current.error).toBeNull();
    });

    it("ignores drops inside the same column and unknown cards", async () => {
        const { result } = renderHook(() => useBoard("p1"));
        await waitFor(() => expect(result.current.cards.length).toBeGreaterThan(0));
        await act(() => result.current.move("t2", "todo"));
        await act(() => result.current.move("missing", "build"));
        expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/move"))).toBe(false);
    });

    it("reports a second change while one is still saving", async () => {
        let release;
        mockApi({
            "POST /api/tasks/t2/move": () => new Promise((resolve) => {
                release = () => resolve(Response.json(card({ id: "t2", title: "Next task", column: "build" })));
            }),
        });
        const { result } = renderHook(() => useBoard("p1"));
        await waitFor(() => expect(result.current.cards.length).toBeGreaterThan(0));
        let first;
        act(() => { first = result.current.move("t2", "build"); });
        await act(() => result.current.move("t1", "build"));
        expect(result.current.error).toBe("Another change is still saving. Try again shortly.");
        await act(async () => {
            release();
            await first;
        });
    });

    it("counts drags so polling pauses while a card is held", async () => {
        const { result } = renderHook(() => useBoard("p1"));
        await waitFor(() => expect(result.current.cards.length).toBeGreaterThan(0));
        let endDrag;
        act(() => { endDrag = result.current.beginDrag(); });
        act(() => endDrag());
        expect(result.current.cards.length).toBeGreaterThan(0);
    });
});
