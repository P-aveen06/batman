import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectsPage from "../../src/ui/pages/ProjectsPage.jsx";
import { fixtures, stubApi } from "./fetch-mock.js";

vi.mock("../../src/ui/run-config.js", () => ({ REAL_RUN_PROJECTS: ["real"], RUN_STARTED_AT: null }));

function standardRoutes(overrides = {}) {
    return {
        "GET /projects": fixtures.projects,
        "GET /projects/shelf/modules": fixtures.modules.shelf,
        "GET /projects/desk/modules": fixtures.modules.desk,
        "GET /tasks": fixtures.tasks,
        ...overrides,
    };
}

describe("ProjectsPage", () => {
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        window.location.hash = "";
    });

    it("shows a loading line and then the projects with their counts", async () => {
        stubApi(standardRoutes());
        render(<ProjectsPage params={{}} />);
        expect(screen.getByText("Loading…")).toBeInTheDocument();
        const shelf = await screen.findByRole("article", { name: "Alpha Shop" });
        expect(within(shelf).getByText((_, element) => element.classList.contains("project-count-main") && element.textContent === "2 of 8 modules done")).toBeInTheDocument();
        expect(within(shelf).getByText("2", { selector: ".project-count-number" })).toBeInTheDocument();
        expect(within(shelf).getByText("5 of 20 subtasks merged")).toBeInTheDocument();
        expect(within(shelf).getByText("1 in progress, 1 subtask needs you")).toBeInTheDocument();
        expect(within(shelf).getByRole("link", { name: /owner\/shelf/ })).toHaveAttribute("href", "https://github.com/owner/shelf");
        const desk = screen.getByRole("article", { name: "Beta Desk" });
        expect(within(desk).getByText("No modules yet.")).toBeInTheDocument();
        expect(within(desk).getByText("Off, 9 subtasks in To Do")).toBeInTheDocument();
        expect(within(desk).queryByText("This project is off, so nothing starts by itself.")).not.toBeInTheDocument();
    });

    it("puts the real run's projects first, also while they are off, and grays out the others that are off", async () => {
        const [shelf, desk] = fixtures.projects;
        const real = { ...desk, id: "real", name: "Real App" };
        stubApi(standardRoutes({ "GET /projects": [desk, shelf, real], "GET /projects/real/modules": [] }));
        render(<ProjectsPage params={{}} />);
        await screen.findByRole("article", { name: "Real App" });
        const cards = screen.getAllByRole("article");
        expect(cards.map((card) => within(card).getByRole("heading").textContent)).toEqual(["Real App", "Alpha Shop", "Beta Desk"]);
        expect(within(cards[0]).getByText("Real run")).toBeInTheDocument();
        expect(within(cards[0]).queryByText("Off")).not.toBeInTheDocument();
        expect(cards[2]).toHaveClass("is-off");
        expect(within(cards[2]).getByText("Off")).toBeInTheDocument();
        expect(within(cards[2]).getByRole("link", { name: "Open" })).toBeInTheDocument();
    });

    it("puts the state line and Open in one footer row", async () => {
        stubApi(standardRoutes());
        render(<ProjectsPage params={{}} />);
        const desk = await screen.findByRole("article", { name: "Beta Desk" });
        const foot = within(desk).getByRole("link", { name: "Open" }).parentElement;
        expect(foot).toHaveClass("project-card-foot");
        expect(within(foot).getByText("Off, 9 subtasks in To Do")).toBeInTheDocument();
    });

    it("lists the subtasks that need you with the blocker headline and place", async () => {
        stubApi(standardRoutes());
        render(<ProjectsPage params={{}} />);
        const list = await screen.findByRole("heading", { name: "1 subtask needs you" });
        const section = list.closest("section");
        expect(within(section).getByText("Still failing after 3 tries")).toBeInTheDocument();
        expect(within(section).getByText("The new code is 76% covered by tests.")).toBeInTheDocument();
        expect(await within(section).findByText("Alpha Shop, Module one, subtask 3 of 4")).toBeInTheDocument();
        expect(within(section).getByRole("link", { name: /See what to do/ })).toHaveAttribute("href", "#/tasks/t1");
    });

    it("turns a project off with the switch and reloads the list", async () => {
        const user = userEvent.setup();
        const patch = vi.fn(() => ({ ...fixtures.projects[0], state: "paused" }));
        const fetchMock = stubApi(standardRoutes({
            "PATCH /projects/shelf": patch,
        }));
        window.localStorage.setItem("batman-board-key", "k");
        render(<ProjectsPage params={{}} />);
        const toggle = await screen.findByRole("switch", { name: "Alpha Shop is on" });
        expect(toggle).toBeChecked();
        await user.click(toggle);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/projects/shelf", expect.objectContaining({ method: "PATCH" })));
        const writeCall = fetchMock.mock.calls.find(([, options]) => options?.method === "PATCH");
        expect(writeCall[1].headers.Authorization).toBe("Bearer k");
        expect(JSON.parse(writeCall[1].body)).toEqual({ state: "paused" });
        window.localStorage.clear();
    });

    it("shows the error when the switch cannot be saved", async () => {
        const user = userEvent.setup();
        stubApi(standardRoutes({
            "PATCH /projects/desk": { __status: 401, body: { error: "A board key is needed to make changes" } },
        }));
        render(<ProjectsPage params={{}} />);
        const toggle = await screen.findByRole("switch", { name: "Beta Desk is off" });
        await act(() => user.click(toggle));
        expect(await screen.findByRole("alert")).toHaveTextContent("A board key is needed to make changes");
    });

    it("shows a plain line when there are no projects", async () => {
        stubApi({ "GET /projects": [], "GET /tasks": fixtures.tasks });
        render(<ProjectsPage params={{}} />);
        expect(await screen.findByText("No projects yet.")).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: /need you/ })).not.toBeInTheDocument();
    });

    it("shows the error from the project list", async () => {
        stubApi({ "GET /projects": { __status: 500, body: { error: "D1 is down" } } });
        render(<ProjectsPage params={{}} />);
        expect(await screen.findByRole("alert")).toHaveTextContent("D1 is down");
    });
});
