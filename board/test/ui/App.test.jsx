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
    expect(await screen.findByText("3 of 10 runs used today")).toBeVisible();
    expect(screen.getAllByRole("heading", { level: 2 }).slice(1).map((heading) => heading.firstChild.textContent.trim()))
        .toEqual(["To Do", "Build", "Code Validation", "In PR", "On Hold"]);
    const cards = queue("todo").getAllByRole("article");
    expect(cards.map((card) => within(card).getByRole("button").textContent)).toEqual([task.title, second.title]);
    const first = within(cards[0]);
    for (const badge of ["Needs you", "Attempt 2 of 3", "Gate failed", "Autopilot"]) expect(first.getByText(badge)).toBeVisible();
    const link = first.getByRole("link", { name: /PR for Build a board/ });
    expect(link).toHaveAttribute("href", task.pr_url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
});

it("creates a card and clears the new-card form only after it is saved", async () => {
    const title = "Review release";
    respond("POST", "/api/tasks", { ...task, id: "created", title, position: 3 }, 201);
    const user = userEvent.setup();
    render(<App />);
    const form = within(screen.getByRole("region", { name: "New card" }));
    expect(form.getByRole("switch", { name: "Autopilot" })).not.toBeChecked();
    await user.type(form.getByLabelText("Title"), title);
    await user.type(form.getByLabelText("Description"), "See the checklist");
    await user.click(form.getByRole("switch", { name: "Autopilot" }));
    await user.click(form.getByRole("button", { name: "Create card" }));
    expectWrite("POST", "/api/tasks", { title, description: "See the checklist", autopilot: true });
    expect(await queue("todo").findByText(title)).toBeVisible();
    expect(form.getByLabelText("Title")).toHaveValue("");
    expect(form.getByRole("switch")).not.toBeChecked();
});

async function openDetails(user, column = "todo") {
    await user.click(await within(await screen.findByTestId(`column-${column}`)).findByText(task.title));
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
    const rows = dialog.getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("time").dateTime)).toEqual([events[1].at, events[0].at]);
    expect(within(rows[0]).getByText("validator")).toBeVisible();
    await user.click(dialog.getByText("Event details"));
    expect(dialog.getByText(/<a href=/)).toBeVisible();
    expect(dialog.queryByRole("link", { name: "Report" })).not.toBeInTheDocument();
});

it("keeps a rejected edit open and saves title, description, multiline checks and autopilot on retry", async () => {
    const url = "/api/tasks/first";
    respond("PATCH", url, { error: "Edit conflict" }, 409);
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openDetails(user);
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Edited card" } });
    fireEvent.change(dialog.getByLabelText("Description"), { target: { value: "New description" } });
    fireEvent.change(dialog.getByLabelText(/Acceptance checks/), { target: { value: " Keep focus \n\nTest it" } });
    await user.click(dialog.getByRole("switch"));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    const patch = { title: "Edited card", description: "New description", autopilot: false, acceptance_checks: ["Keep focus", "Test it"] };
    expectWrite("PATCH", url, patch);
    expect(await dialog.findByRole("alert")).toHaveTextContent("Edit conflict");
    expect(dialog.getByLabelText("Title")).toHaveValue(patch.title);

    respond("PATCH", url, { ...task, ...patch });
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(await queue("todo").findByText(patch.title)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("shows the stall warning with local hours and minutes, or no time when the lease is missing", async () => {
    const expiry = new Date(2026, 11, 19, 8, 5).toISOString();
    respond("GET", "/api/tasks", { build: [
        { ...task, run_status: "running", stalled: true, stalled_since: expiry },
        { ...second, run_status: "running", stalled: true, stalled_since: null },
    ] });
    render(<App />);
    expect(await screen.findByText("Stalled: harness not responding since 08:05")).toBeVisible();
    expect(screen.getByText("Stalled: harness not responding")).toBeVisible();
});

const outOfTries = { ...task, column: "on_hold", attempt: 3 };

it("does not offer retry or start over if the card is not eligible", async () => {
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openDetails(user);
    expect(dialog.queryByLabelText("Retry notes")).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Start over" })).not.toBeInTheDocument();
});

it("shows retry refusals in the board alert and posts the draft notes on success", async () => {
    const url = "/api/tasks/first/retry";
    respond("GET", "/api/tasks", { on_hold: [outOfTries] });
    respond("POST", url, { error: "10 of 10 runs used today" }, 429);
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openDetails(user, "on_hold");
    const notes = dialog.getByLabelText("Retry notes");
    const button = dialog.getByRole("button", { name: "Retry with my notes" });
    expect(button).toBeDisabled();
    await user.type(notes, " Keep this branch ");
    await user.click(button);
    expectWrite("POST", url, { notes: "Keep this branch" });
    expect(await dialog.findByRole("alert")).toHaveTextContent("10 of 10 runs used today");
    expect(notes).toHaveValue(" Keep this branch ");

    respond("POST", url, { ...task, column: "build", attempt: 4, retry_limit: 4, run_status: "queued" });
    await user.click(button);
    expect(await queue("build").findByText(task.title)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("asks before starting over and moves to To Do only after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const url = "/api/tasks/first/move";
    respond("GET", "/api/tasks", { on_hold: [outOfTries] });
    respond("POST", url, { ...task, attempt: 0, run_number: 2, run_status: "idle" });
    const user = userEvent.setup();
    render(<App />);
    const dialog = await openDetails(user, "on_hold");
    const button = dialog.getByRole("button", { name: "Start over" });
    await user.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("moves the card to To Do"));
    expect(requests("POST", url)).toHaveLength(0);
    await user.click(button);
    expect(confirm).toHaveBeenCalledTimes(2);
    expectWrite("POST", url, { to: "todo" });
    expect(await queue("todo").findByText(task.title)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("displays structured checks and keeps them structured when adding a manual line", async () => {
    const check = { kind: "http", path: "/api/todos", expect_status: 400 };
    const line = JSON.stringify(check);
    const user = userEvent.setup();
    respond("GET", "/api/tasks", { todo: [{ ...task, acceptance_checks: [check] }] });
    const url = "/api/tasks/first";
    const patch = { title: task.title, description: task.description, autopilot: true, acceptance_checks: [check, "Check focus"] };
    respond("PATCH", url, { ...task, ...patch });
    render(<App />);
    const dialog = await openDetails(user);
    const checks = dialog.getByLabelText(/Acceptance checks/);
    expect(checks).toHaveValue(line);
    fireEvent.change(checks, { target: { value: `${line}\nCheck focus` } });
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expectWrite("PATCH", url, patch);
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

it("refreshes cards and usage every five seconds without replacing the user's drafts", async () => {
    vi.useFakeTimers();
    render(<App />);
    await advance(0);
    fireEvent.click(queue("todo").getByText(task.title));
    const dialog = within(screen.getByRole("dialog", { name: "Card details" }));
    const newCard = within(screen.getByRole("region", { name: "New card" }));
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Local draft" } });
    fireEvent.change(newCard.getByLabelText("Title"), {
        target: { value: "New-card draft" },
    });
    respond("GET", "/api/tasks", { todo: [{ ...task, title: "Remote change" }] });
    respond("GET", "/api/usage", { used: 4, limit: 10 });
    await advance(4999);
    expect(requests("GET", "/api/tasks")).toHaveLength(1);
    await advance(1);
    expect(screen.getByText("4 of 10 runs used today")).toBeVisible();
    expect(queue("todo").getByText("Remote change")).toBeVisible();
    expect(dialog.getByLabelText("Title")).toHaveValue("Local draft");
    expect(newCard.getByLabelText("Title")).toHaveValue("New-card draft");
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
    const form = within(screen.getByRole("region", { name: "New card" }));
    fireEvent.change(form.getByLabelText("Title"), { target: { value: saved.title } });
    fireEvent.click(form.getByRole("button", { name: "Create card" }));
    await advance(0);
    expect(queue("todo").getByText(saved.title)).toBeVisible();

    await act(async () => { refreshed.resolve(Response.json({ todo: [task, second] })); });
    expect(queue("todo").getByText(saved.title)).toBeVisible();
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
