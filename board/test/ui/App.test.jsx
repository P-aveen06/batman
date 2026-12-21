import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../../src/ui/App.jsx";

const task = {
    id: "first", title: "Build a board", column: "todo", position: 1, autopilot: true,
    description: "Initial description", acceptance_checks: ["Keyboard works"],
    run_status: "needs_you", attempt: 2, retry_limit: 3, last_gate: "failed",
    pr_url: "https://example.test/pull/42",
};
const second = { ...task, id: "second", title: "Second card", position: 2, pr_url: null };
const events = [
    { id: "old", at: "2026-12-19T01:00:00.000Z", actor: "harness", summary: "Started" },
    {
        id: "new", at: "2026-12-19T02:00:00.000Z", actor: "validator", summary: "Checked the board",
        details: { link: "<a href='https://example.test/report'>Report</a>" },
    },
];
const timelinePath = "/api/tasks/first/events";
const get = (path) => [path, { method: "GET" }];
let routes;
let fetchMock;

function respond(method, path, body, status = 200) {
    routes.set(`${method} ${path}`, () => Response.json(body, { status }));
}

function requests(method, path) {
    return fetchMock.mock.calls.filter(([url, options]) => url === path && options.method === method);
}

function expectWrite(method, path, body) {
    expect(requests(method, path)).toHaveLength(1);
    expect(JSON.parse(requests(method, path)[0][1].body)).toEqual(body);
}

const queue = (name) => within(screen.getByTestId(`column-${name}`));

beforeEach(() => {
    routes = new Map();
    respond("GET", "/api/tasks", { todo: [second, task] });
    respond("GET", "/api/usage", { used: 3, limit: 10 });
    respond("GET", "/api/health", null);
    respond("GET", timelinePath, events);
    fetchMock = vi.fn(async (url, { method }) => {
        const route = routes.get(`${method} ${url}`);
        if (!route) throw new Error(`Unexpected request: ${method} ${url}`);
        return route();
    });
    vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it("shows ordered queues, card badges, a safe PR link and the daily run budget", async () => {
    render(<App />);
    expect(await screen.findByRole("status", { name: "3 of 10 runs used today" })).toHaveTextContent("3 / 10");
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.children[1].textContent.trim()))
        .toEqual(["To Do", "Build", "Code Validation", "In PR", "On Hold"]);
    expect(queue("build").getByText("Tirion CLI")).toBeVisible();
    expect(queue("build").getByText("Omega Agents")).toBeVisible();
    expect(queue("validation").getByText("SonarQube")).toBeVisible();
    expect(queue("validation").getByText("Omega Agents")).toBeVisible();
    expect(queue("todo").queryByText("Omega Agents")).not.toBeInTheDocument();
    const cards = queue("todo").getAllByRole("article");
    expect(cards.map((card) => within(card).getByRole("button").textContent)).toEqual([task.title, second.title]);
    const first = within(cards[0]);
    expect(first.getByText("Needs you")).toBeVisible();
    expect(first.getByLabelText("Attempt 2 of 3")).toHaveTextContent("2/3");
    expect(first.getByText("Gate failed")).toBeVisible();
    expect(first.getByLabelText("Autopilot")).toBeVisible();
    const link = first.getByRole("link", { name: /PR for Build a board/ });
    expect(link).toHaveAttribute("href", task.pr_url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
});

it("renders a warning badge for a stalled running card", async () => {
    respond("GET", "/api/tasks", { build: [{ ...task, column: "build", run_status: "running", stalled: true }] });
    render(<App />);
    expect(await screen.findByText("Stalled")).toHaveClass("badge", "stalled");
    expect(screen.getByText("Running")).toBeVisible();
});

it("creates a card from the New card modal and closes it after saving", async () => {
    const title = "Review release";
    respond("POST", "/api/tasks", { ...task, id: "created", title, position: 3 }, 201);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "New card" }));
    const form = within(screen.getByRole("dialog", { name: "New card" }));
    expect(form.getByRole("switch", { name: "Autopilot" })).not.toBeChecked();
    await user.type(form.getByLabelText("Title"), title);
    await user.type(form.getByLabelText("Description"), "See the checklist");
    await user.click(form.getByRole("switch", { name: "Autopilot" }));
    await user.click(form.getByRole("button", { name: "Create card" }));
    expectWrite("POST", "/api/tasks", { title, description: "See the checklist", autopilot: true });
    expect(await queue("todo").findByText(title)).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "New card" })).not.toBeInTheDocument();
});

async function openDetails(user) {
    await user.click(await within(await screen.findByTestId("column-todo")).findByText(task.title));
    return within(screen.getByRole("dialog", { name: "Card details" }));
}

it("loads the timeline newest first and displays details as text", async () => {
    const user = userEvent.setup();
    render(<App />);
    const title = await screen.findByText(task.title);
    title.focus();
    await user.keyboard("[Enter]");
    const dialog = within(screen.getByRole("dialog", { name: "Card details" }));
    expect(await dialog.findByText("Checked the board")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(...get(timelinePath));
    const rows = within(dialog.getByRole("region", { name: "Timeline" })).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("time").dateTime)).toEqual([events[1].at, events[0].at]);
    expect(within(rows[0]).getByText("validator")).toBeVisible();
    await user.click(dialog.getByText("Event details"));
    expect(dialog.getByText(/<a href=/)).toBeVisible();
    expect(dialog.queryByRole("link", { name: "Report" })).not.toBeInTheDocument();
});

it("shows the failure reason on the card and in details only while it needs you", async () => {
    const reason = "The app could not install its dependencies because the workspace contains a directory the harness cannot write to.";
    respond("GET", "/api/tasks", { todo: [{ ...task, needs_you_reason: reason }, { ...second, run_status: "queued", needs_you_reason: reason }] });
    const user = userEvent.setup();
    render(<App />);
    const line = await screen.findByText(reason);
    expect(line).toHaveClass("card-reason");
    expect(line).toHaveAttribute("title", reason);
    const dialog = await openDetails(user);
    expect(dialog.getByText(reason)).toBeVisible();
});

it("shows legacy and structured checks read-only and leaves them out of a saved edit", async () => {
    const url = "/api/tasks/first";
    const check = { id: "AC1", title: "Reject blank input", type: "http", expected: { status: 400 }, description: "Send an empty title" };
    const card = { ...task, acceptance_checks: [...task.acceptance_checks, check] };
    respond("GET", "/api/tasks", { todo: [card] });
    respond("PATCH", url, { error: "Edit conflict" }, 409);
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openDetails(user);
    const checks = within(dialog.getByRole("region", { name: "Acceptance checks" }));
    const [legacy, structured] = checks.getAllByRole("listitem");
    expect(legacy).toHaveTextContent("Keyboard works");
    expect(structured).toHaveTextContent("AC1: Reject blank input (http)");
    expect(structured).toHaveTextContent("Send an empty title");
    expect(structured).toHaveTextContent('Expected: {"status":400}');
    expect(checks.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Edited card" } });
    fireEvent.change(dialog.getByLabelText("Description"), { target: { value: "New description" } });
    await user.click(dialog.getByRole("switch"));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    const patch = { title: "Edited card", description: "New description", autopilot: false };
    expectWrite("PATCH", url, patch);
    expect(await dialog.findByRole("alert")).toHaveTextContent("Edit conflict");
    expect(dialog.getByLabelText("Title")).toHaveValue(patch.title);

    respond("PATCH", url, { ...card, ...patch });
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(JSON.parse(requests("PATCH", url)[1][1].body)).toEqual(patch);
    expect(await queue("todo").findByText(patch.title)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("posts a comment and reloads the timeline after success", async () => {
    const url = "/api/tasks/first/comments";
    const entry = { id: "comment", at: "2026-12-19T03:00:00.000Z", actor: "paveen", summary: "Ready for review" };
    routes.set(`POST ${url}`, () => {
        respond("GET", timelinePath, [...events, entry]);
        return Response.json(entry, { status: 201 });
    });
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openDetails(user);
    await dialog.findByText("Checked the board");
    await user.type(dialog.getByLabelText("Comment"), entry.summary);
    await user.click(dialog.getByRole("button", { name: "Post comment" }));
    expectWrite("POST", url, { text: entry.summary });
    expect(await dialog.findByText(entry.summary)).toBeVisible();
    expect(requests("GET", timelinePath)).toHaveLength(2);
    expect(dialog.getByLabelText("Comment")).toHaveValue("");
});

async function advance(ms) {
    await act(() => vi.advanceTimersByTimeAsync(ms));
}

it("shows the harness health banner until the next poll sees recovery", async () => {
    vi.useFakeTimers();
    respond("GET", "/api/health", { healthy: false, failures: [
        { service: "sonar", status: "invalid_credentials" }, { service: "github", status: 403 },
    ] });
    render(<App />);
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Harness is not claiming new cards: Sonar (invalid credentials), GitHub (HTTP 403).");
    expect(queue("todo").getByText(task.title)).toBeVisible();

    respond("GET", "/api/health", { healthy: true, failures: [] });
    await advance(5_000);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("refreshes cards and usage every five seconds without replacing the user's drafts", async () => {
    vi.useFakeTimers();
    render(<App />);
    await advance(0);
    fireEvent.click(queue("todo").getByText(task.title));
    const dialog = within(screen.getByRole("dialog", { name: "Card details" }));
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Local draft" } });
    respond("GET", "/api/tasks", { todo: [{ ...task, title: "Remote change" }] });
    respond("GET", "/api/usage", { used: 4, limit: 10 });
    await advance(4999);
    expect(requests("GET", "/api/tasks")).toHaveLength(1);
    await advance(1);
    expect(screen.getByRole("status", { name: "4 of 10 runs used today" })).toHaveTextContent("4 / 10");
    expect(queue("todo").getByText("Remote change")).toBeVisible();
    expect(dialog.getByLabelText("Title")).toHaveValue("Local draft");
});

it("does not apply a poll that started before a card save", async () => {
    vi.useFakeTimers();
    const refreshed = Promise.withResolvers();
    render(<App />);
    await advance(0);
    routes.set("GET /api/tasks", () => refreshed.promise);
    await advance(5000);

    const saved = { ...second, id: "saved", position: 3, title: "New local card" };
    respond("POST", "/api/tasks", saved, 201);
    fireEvent.click(screen.getByRole("button", { name: "New card" }));
    const form = within(screen.getByRole("dialog", { name: "New card" }));
    fireEvent.change(form.getByLabelText("Title"), { target: { value: saved.title } });
    fireEvent.click(form.getByRole("button", { name: "Create card" }));
    await advance(0);
    expect(queue("todo").getByText(saved.title)).toBeVisible();

    await act(async () => { refreshed.resolve(Response.json({ todo: [task, second] })); });
    expect(queue("todo").getByText(saved.title)).toBeVisible();
});

it("filters cards by quick filter pills and search text", async () => {
    const doneCard = { ...task, id: "done-card", title: "Shipped feature", run_status: "done", autopilot: false, column: "in_pr", position: 1 };
    const idleCard = { ...task, id: "idle-card", title: "Backlog idea", run_status: "idle", autopilot: false, column: "todo", position: 1, needs_you_reason: null };
    respond("GET", "/api/tasks", { todo: [idleCard], build: [{ ...task, column: "build", needs_you_reason: "Check format failed" }], in_pr: [doneCard] });
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText("Backlog idea")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Needs you (1)" }));
    expect(queue("build").getByText(task.title)).toBeVisible();
    expect(queue("todo").queryByText("Backlog idea")).not.toBeInTheDocument();
    expect(queue("in_pr").queryByText("Shipped feature")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All" }));
    await user.type(screen.getByRole("searchbox", { name: "Search cards" }), "shipped");
    expect(queue("in_pr").getByText("Shipped feature")).toBeVisible();
    expect(queue("build").queryByText(task.title)).not.toBeInTheDocument();
});

function boardGeometry() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
        const column = this.closest("[data-testid^='column-']");
        const key = column?.dataset.testid;
        const order = ["column-todo", "column-build", "column-validation", "column-in_pr", "column-on_hold"];
        const x = order.indexOf(key) * 240;
        if (this.firstElementChild?.classList.contains("card-drag-overlay")) return new DOMRect(10, 50, 180, 65);
        if (this.hasAttribute("data-card-id")) {
            const row = this.getAttribute("data-card-id") === second.id ? 1 : 0;
            return new DOMRect(x + 10, 50 + 80 * row, 180, 65);
        }
        return key ? new DOMRect(x, 35, 200, 220) : new DOMRect();
    });
}

const draggable = () => queue("todo").getByText(task.title).closest("[data-card-id]");

it.each([[409, "Move not allowed"], [429, "10 of 10 runs used today"]])(
    "rolls a refused drag back and shows the %s error", async (status, message) => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
        boardGeometry();
        respond("GET", "/api/tasks", { todo: [task, second], build: [{ ...task, id: "building", title: "Building" }] });
        const url = "/api/tasks/first/move";
        const { promise, resolve } = Promise.withResolvers();
        routes.set(`POST ${url}`, () => promise);
        render(<App />);
        await advance(0);
        fireEvent.mouseDown(draggable(), { clientX: 85, clientY: 80, button: 0 });
        fireEvent.mouseMove(document, { clientX: 95, clientY: 80, buttons: 1 });
        await advance(5000);
        expect(requests("GET", "/api/tasks")).toHaveLength(1);
        fireEvent.mouseMove(document, { clientX: 335, clientY: 80, buttons: 1 });
        fireEvent.mouseUp(document, { clientX: 335, clientY: 80, button: 0 });
        expectWrite("POST", url, { to: "build", position: 1 });
        expect(queue("build").getByText(task.title)).toBeVisible();
        await advance(5000);
        expect(requests("GET", "/api/usage")).toHaveLength(1);

        await act(async () => { resolve(Response.json({ error: message }, { status })); });
        expect(screen.getByRole("alert")).toHaveTextContent(message);
        if (status === 429) {
            expect(screen.getByRole("alert")).toHaveTextContent("Your daily run limit resets at midnight IST.");
        }
        expect(queue("todo").getByText(task.title)).toBeVisible();
        expect(queue("build").queryByText(task.title)).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        await advance(5000);
        expect(requests("GET", "/api/tasks")).toHaveLength(2);
    },
);

it("saves a same-column keyboard reorder at a one-based position", async () => {
    boardGeometry();
    const url = "/api/tasks/first/move";
    respond("POST", url, { ...task, position: 2 });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(task.title);
    draggable().focus();
    await user.keyboard("[Space][ArrowDown][Space]");
    expectWrite("POST", url, { to: "todo", position: 2 });
    await waitFor(() => expect(queue("todo").getAllByRole("article").map((card) => within(card).getByRole("button").textContent))
        .toEqual([second.title, task.title]));
});
