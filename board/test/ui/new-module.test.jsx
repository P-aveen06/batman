import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NewModulePage from "../../src/ui/pages/NewModulePage.jsx";

const PROJECTS = [
    { id: "shelfwise", name: "Shelfwise", state: "running" },
    { id: "chairtime", name: "Chairtime", state: "paused" },
];
const MODULES = [
    { id: "m1", key: "products", title: "Products", tasks: [] },
    { id: "m2", key: "stock", title: "Stock counts", tasks: [] },
];

function json(body, status = 200) {
    return { ok: status < 400, status, json: async () => body };
}

function routeFor(url, options) {
    const method = options.method ?? "GET";
    if (url === "/api/projects") return json(PROJECTS);
    if (url === "/api/projects/shelfwise/modules" && method === "GET") return json(MODULES);
    if (url === "/api/projects/shelfwise/modules" && method === "POST") {
        return json({ key: "price-history" }, 201);
    }
    return json({ error: `unexpected ${method} ${url}` }, 404);
}

let fetchMock;

function renderPage() {
    return render(<NewModulePage params={{ project: "shelfwise" }} />);
}

function subtaskInput(number) {
    return screen.getByLabelText(`Subtask ${number} title`);
}

beforeEach(() => {
    window.location.hash = "";
    fetchMock = vi.fn(async (url, options = {}) => routeFor(url, options));
    vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

async function addSubtasks(user, titles) {
    const quick = screen.getByLabelText("Add a subtask");
    for (const title of titles) {
        await user.type(quick, `${title}{Enter}`);
    }
}

describe("NewModulePage", () => {
    it("loads the projects and the modules of the chosen project", async () => {
        renderPage();
        expect(await screen.findByRole("button", { name: "Shelfwise" })).toHaveAttribute("aria-pressed", "true");
        expect(fetchMock).toHaveBeenCalledWith("/api/projects/shelfwise/modules", expect.anything());
    });

    it("lists modules that must finish first and keeps the chosen keys", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Needs another module first?" }));
        await user.click(screen.getByRole("button", { name: "Products" }));
        expect(screen.getByRole("button", { name: "Products" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByRole("button", { name: "After: Products" })).toBeInTheDocument();
    });

    it("says there are no modules when the project has none", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            url === "/api/projects/shelfwise/modules" ? json([]) : routeFor(url, options)
        ));
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Needs another module first?" }));
        expect(await screen.findByText("This project has no modules yet.")).toBeInTheDocument();
    });

    it("adds a subtask on Enter and keeps the cursor in the add field", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["Record price changes", "Show the list"]);
        expect(subtaskInput(1)).toHaveValue("Record price changes");
        expect(subtaskInput(2)).toHaveValue("Show the list");
        expect(document.activeElement).toBe(screen.getByLabelText("Add a subtask"));
        expect(screen.getByRole("heading", { name: "Show the list" })).toBeInTheDocument();
    });

    it("adds one subtask per line when a list is pasted", async () => {
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        const quick = screen.getByLabelText("Add a subtask");
        fireEvent.paste(quick, { clipboardData: { getData: () => "- Record prices\n2. Show the list\n\nFilter" } });
        expect(subtaskInput(1)).toHaveValue("Record prices");
        expect(subtaskInput(2)).toHaveValue("Show the list");
        expect(subtaskInput(3)).toHaveValue("Filter");
        expect(quick).toHaveValue("");
    });

    it("pastes a single line as normal text", async () => {
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        const quick = screen.getByLabelText("Add a subtask");
        fireEvent.paste(quick, { clipboardData: { getData: () => "Only one" } });
        expect(screen.queryByLabelText("Subtask 1 title")).toBeNull();
    });

    it("inserts a new subtask below on Enter in the middle of the list", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["First", "Third"]);
        await user.click(subtaskInput(1));
        await user.type(subtaskInput(1), "{Enter}");
        expect(subtaskInput(2)).toHaveValue("");
        expect(document.activeElement).toBe(subtaskInput(2));
        expect(subtaskInput(3)).toHaveValue("Third");
    });

    it("removes an empty subtask on Backspace and moves focus up", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["First"]);
        await user.click(subtaskInput(1));
        await user.type(subtaskInput(1), "{Enter}");
        await user.type(subtaskInput(2), "{Backspace}");
        expect(screen.queryByLabelText("Subtask 2 title")).toBeNull();
        expect(document.activeElement).toBe(subtaskInput(1));
    });

    it("moves a subtask up and down with its details", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["Alpha", "Beta"]);
        await user.click(screen.getByRole("button", { name: "Move subtask 2 up" }));
        expect(subtaskInput(1)).toHaveValue("Beta");
        expect(subtaskInput(2)).toHaveValue("Alpha");
        await user.click(screen.getByRole("button", { name: "Move subtask 1 down" }));
        expect(subtaskInput(1)).toHaveValue("Alpha");
    });

    it("removes the selected subtask with its remove button", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["Alpha", "Beta"]);
        await user.click(screen.getByRole("button", { name: "Remove subtask 2" }));
        expect(screen.queryByLabelText("Subtask 2 title")).toBeNull();
        expect(subtaskInput(1)).toHaveValue("Alpha");
    });

    it("adds done-when criteria with Enter and removes an empty one on Backspace", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["Alpha"]);
        await user.click(screen.getByRole("button", { name: "Add a criterion" }));
        const first = screen.getByLabelText("Criterion 1");
        expect(document.activeElement).toBe(first);
        await user.type(first, "Editing adds one entry{Enter}");
        expect(document.activeElement).toBe(screen.getByLabelText("Criterion 2"));
        await user.type(screen.getByLabelText("Criterion 2"), "{Backspace}");
        expect(screen.queryByLabelText("Criterion 2")).toBeNull();
        expect(screen.getByLabelText("Criterion 1")).toHaveValue("Editing adds one entry");
    });

    it("shows the details of the selected subtask and its type", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["Alpha"]);
        await user.click(screen.getByRole("button", { name: "Bug" }));
        expect(screen.getByRole("button", { name: "Bug" })).toHaveAttribute("aria-pressed", "true");
        await user.type(screen.getByLabelText("Details (optional)"), "See it on the list");
        await user.type(screen.getByLabelText("Leave alone (optional)"), "Suppliers");
        await user.click(screen.getByRole("button", { name: "Add another subtask" }));
        expect(document.activeElement).toBe(screen.getByLabelText("Add a subtask"));
    });

    it("says what to add when there are no subtasks", async () => {
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        expect(screen.getByText("Add a subtask on the left, then say here how you’ll know it’s done.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Add module with 0 subtasks" })).toBeDisabled();
        expect(screen.getByText("Add at least one subtask.")).toBeInTheDocument();
    });

    it("adds module-wide criteria and counts them", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.click(screen.getByRole("button", { name: "Add module-wide criteria" }));
        await user.click(screen.getByRole("button", { name: "Add a criterion" }));
        await user.type(screen.getByLabelText("Criterion 1"), "Every price is kept");
        expect(screen.getByRole("button", { name: "1 module-wide criterion" })).toBeInTheDocument();
    });

    it("submits the same body the preview shows and goes to the modules page", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.type(screen.getByLabelText("New module"), "Price history");
        await addSubtasks(user, ["Record price changes"]);
        await user.click(screen.getByRole("button", { name: "Show API request" }));
        const preview = screen.getByText(/POST \/api\/projects\/shelfwise\/modules/).textContent;
        const sent = JSON.parse(preview.slice(preview.indexOf("{")));
        await user.click(screen.getByRole("button", { name: "Add module with 1 subtask" }));
        await waitFor(() => expect(window.location.hash).toBe("#/projects/shelfwise"));
        const post = fetchMock.mock.calls.find(([, options]) => options?.method === "POST");
        expect(post[0]).toBe("/api/projects/shelfwise/modules");
        expect(JSON.parse(post[1].body)).toEqual(sent);
        expect(sent.key).toBe("price-history");
        expect(post[1].headers.Authorization).toBeUndefined();
    });

    it("keeps the draft and shows the error when saving fails", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            options.method === "POST" ? json({ error: "A module with this key is taken" }, 409) : routeFor(url, options)
        ));
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.type(screen.getByLabelText("New module"), "Price history");
        await addSubtasks(user, ["Record price changes"]);
        await user.click(screen.getByRole("button", { name: "Add module with 1 subtask" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("A module with this key is taken");
        expect(screen.getByLabelText("New module")).toHaveValue("Price history");
        expect(subtaskInput(1)).toHaveValue("Record price changes");
    });

    it("shows the API request with the key from the title, which can be edited", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.type(screen.getByLabelText("New module"), "Price history");
        await user.click(screen.getByRole("button", { name: "Show API request" }));
        expect(screen.getByText(/"key": "price-history"/)).toBeInTheDocument();
        const key = screen.getByLabelText(/Key \(made from the title/);
        await user.clear(key);
        await user.type(key, "prices");
        expect(screen.getByText(/"key": "prices"/)).toBeInTheDocument();
        expect(screen.getByText(/Authorization: Bearer <your key>/)).toBeInTheDocument();
    });

    it("copies the request to the clipboard", async () => {
        const user = userEvent.setup();
        const writeText = vi.fn(async () => {});
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        await user.click(screen.getByRole("button", { name: "Show API request" }));
        await user.click(screen.getByRole("button", { name: "Copy request" }));
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining("POST /api/projects/shelfwise/modules"));
        expect(await screen.findByText("Copied.")).toBeInTheDocument();
    });

    it("reports a copy that is refused", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => { throw new Error("denied"); }) } });
        await user.click(screen.getByRole("button", { name: "Show API request" }));
        await user.click(screen.getByRole("button", { name: "Copy request" }));
        expect(screen.queryByText("Copied.")).toBeNull();
    });

    it("switches Autopilot off and says so, and opens what it does", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        expect(screen.getByText("Autopilot is on.")).toBeInTheDocument();
        await user.click(screen.getByRole("switch"));
        expect(screen.getByText("Autopilot is off.")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "What Autopilot does" }));
        expect(screen.getByRole("heading", { name: "Autopilot" })).toBeInTheDocument();
    });

    it("drops the chosen modules when another project is picked", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            url === "/api/projects/chairtime/modules" ? json([]) : routeFor(url, options)
        ));
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Needs another module first?" }));
        await user.click(screen.getByRole("button", { name: "Products" }));
        await user.click(screen.getByRole("button", { name: "Chairtime" }));
        expect(screen.getByRole("button", { name: "Chairtime" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByRole("button", { name: "Needs another module first?" })).toBeInTheDocument();
    });

    it("shows the project error when projects cannot be loaded", async () => {
        fetchMock.mockImplementation(async () => json({ error: "Network down" }, 500));
        renderPage();
        expect((await screen.findAllByRole("alert"))[0]).toHaveTextContent("Network down");
    });

    it("selects a subtask from its count button", async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole("button", { name: "Shelfwise" });
        await addSubtasks(user, ["Alpha", "Beta"]);
        await user.click(screen.getByRole("button", { name: "Open subtask 1" }));
        expect(screen.getByRole("heading", { name: "Alpha" })).toBeInTheDocument();
        expect(within(screen.getByRole("region", { name: "Subtask details" })).getByRole("heading", { name: "Alpha" })).toBeInTheDocument();
    });
});
