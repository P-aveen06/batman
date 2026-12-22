import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NewTaskPage from "../../src/ui/pages/NewTaskPage.jsx";

const PROJECTS = [
    { id: "shelfwise", name: "Shelfwise", state: "running" },
    { id: "chairtime", name: "Chairtime", state: "paused" },
];

function json(body, status = 200) {
    return { ok: status < 400, status, json: async () => body };
}

let fetchMock;

beforeEach(() => {
    window.location.hash = "";
    fetchMock = vi.fn(async (url, options = {}) => {
        if (url === "/api/projects") return json(PROJECTS);
        if (url === "/api/tasks" && options.method === "POST") return json({ id: "t9" }, 201);
        return json({ error: `unexpected ${url}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("NewTaskPage", () => {
    it("starts with the project from the link and an empty title that cannot be sent", async () => {
        render(<NewTaskPage params={{ project: "chairtime" }} />);
        expect(await screen.findByRole("button", { name: "Chairtime" })).toHaveAttribute("aria-pressed", "true");
        expect(screen.getByRole("button", { name: "Add subtask" })).toBeDisabled();
        expect(screen.getByText("Name the subtask.")).toBeInTheDocument();
    });

    it("picks a project and sends one loose subtask with its fields", async () => {
        const user = userEvent.setup();
        render(<NewTaskPage params={{}} />);
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.click(screen.getByRole("button", { name: "Chairtime" }));
        await user.type(screen.getByLabelText("Title"), "  Fix the receipt footer  ");
        await user.click(screen.getByRole("button", { name: "Bug" }));
        await user.type(screen.getByLabelText("Details (optional)"), "It is cut off");
        await user.type(screen.getByLabelText("Leave alone (optional)"), "The totals");
        await user.click(screen.getByRole("button", { name: "Add a criterion" }));
        await user.type(screen.getByLabelText("Criterion 1"), "The footer is whole");
        await user.click(screen.getByRole("button", { name: "Add subtask" }));
        await waitFor(() => expect(window.location.hash).toBe("#/projects/chairtime"));
        const post = fetchMock.mock.calls.find(([, options]) => options?.method === "POST");
        expect(JSON.parse(post[1].body)).toEqual({
            title: "Fix the receipt footer",
            type: "bug",
            description: "It is cut off",
            out_of_scope: "The totals",
            acceptance_criteria: ["The footer is whole"],
            project_id: "chairtime",
            autopilot: true,
        });
    });

    it("turns Autopilot off, says so and shows what it does", async () => {
        const user = userEvent.setup();
        render(<NewTaskPage params={{ project: "shelfwise" }} />);
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.click(screen.getByRole("switch"));
        expect(screen.getByText("Autopilot is off.")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "What Autopilot does" }));
        expect(screen.getByRole("heading", { name: "Autopilot" })).toBeInTheDocument();
    });

    it("keeps the typed subtask and shows the error when saving fails", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            options.method === "POST" ? json({ error: "Title is too long" }, 400) : json(PROJECTS)
        ));
        const user = userEvent.setup();
        render(<NewTaskPage params={{ project: "shelfwise" }} />);
        await screen.findByRole("button", { name: "Shelfwise" });
        await user.type(screen.getByLabelText("Title"), "Fix it");
        await user.click(screen.getByRole("button", { name: "Add subtask" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Title is too long");
        expect(screen.getByLabelText("Title")).toHaveValue("Fix it");
    });

    it("shows a projects error when they cannot be loaded", async () => {
        fetchMock.mockImplementation(async () => json({ error: "Down" }, 500));
        render(<NewTaskPage params={{ project: "shelfwise" }} />);
        expect(await screen.findByRole("alert")).toHaveTextContent("Down");
    });
});
