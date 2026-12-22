import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ModulesPage from "../../src/ui/pages/ModulesPage.jsx";

const json = (body, status = 200) => () => Response.json(body, { status });

const project = { id: "p1", name: "Project One", repo: "owner/repo-one", state: "running" };
const modules = [
    { id: "m1", title: "Alpha", goal: "First goal", position: 1, status: "done", merged: 2, total: 2, waiting_for: [], tasks: [] },
    { id: "m2", title: "Beta", goal: "Second goal", position: 2, status: "needs_you", merged: 1, total: 3, waiting_for: [], tasks: [] },
    {
        id: "m3", title: "Gamma", goal: "Third", position: 3, status: "waiting", merged: 0, total: 2,
        waiting_for: [{ key: "beta", title: "Beta" }], tasks: [],
    },
];
const subtask = (overrides) => ({
    id: "x", title: "Subtask", column: "todo", run_status: "idle", module_id: "m2", module_position: 1,
    merged_at: null, type: "feature", acceptance_criteria: ["one", "two"], position: 1, ...overrides,
});
const tasks = {
    todo: [
        subtask({ id: "b3", title: "Beta three", module_position: 3 }),
        subtask({ id: "g1", title: "Gamma one", module_id: "m3", module_position: 1, acceptance_criteria: [] }),
        subtask({ id: "loose1", title: "Loose task", module_id: null, module_position: null, type: null, acceptance_criteria: null }),
    ],
    build: [subtask({ id: "b2", title: "Beta two", column: "build", run_status: "needs_you", module_position: 2 })],
    validation: [],
    in_pr: [subtask({ id: "b1", title: "Beta one", column: "in_pr", module_position: 1, merged_at: "2026-12-20T10:00:00Z" })],
    on_hold: [],
};
const status = { next: { task_id: "loose1", title: "Loose task", project_id: "p1", project_name: "Project One", module_title: null } };

let fetchMock;

function mockApi(routes) {
    fetchMock = vi.fn(async (url) => {
        const handler = routes[url];
        return handler ? handler() : Response.json({ error: `No route ${url}` }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
}

function defaultRoutes(overrides = {}) {
    return {
        "/api/projects": json([project]),
        "/api/projects/p1/modules": json(modules),
        "/api/tasks?project=p1": json(tasks),
        "/api/status": json(status),
        ...overrides,
    };
}

beforeEach(() => {
    mockApi(defaultRoutes());
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const renderPage = () => render(<ModulesPage params={{ project: "p1" }} />);

describe("ModulesPage", () => {
    it("shows loading text until the project loads", () => {
        renderPage();
        expect(screen.getByText("Loading…")).toBeInTheDocument();
    });

    it("shows the project header with its state, repo link and tabs", async () => {
        renderPage();
        expect(await screen.findByRole("heading", { level: 1, name: "Project One" })).toBeInTheDocument();
        expect(screen.getByText("Running")).toBeInTheDocument();
        const repo = screen.getByRole("link", { name: /owner\/repo-one/ });
        expect(repo).toHaveAttribute("href", "https://github.com/owner/repo-one");
        expect(repo).toHaveAttribute("target", "_blank");
        expect(repo).toHaveAttribute("rel", "noopener noreferrer");
        const tabs = screen.getByRole("navigation", { name: "Project views" });
        expect(within(tabs).getByRole("link", { name: "Modules" })).toHaveAttribute("aria-current", "page");
        expect(within(tabs).getByRole("link", { name: "Board" })).toHaveAttribute("href", "#/projects/p1/board");
    });

    it("explains the order and links to adding a module", async () => {
        renderPage();
        expect(await screen.findByText(/Modules run from top to bottom/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Add a module" })).toHaveAttribute("href", "#/new-module?project=p1");
    });

    it("counts finished modules and shows them only when asked", async () => {
        const user = userEvent.setup();
        renderPage();
        const toggle = await screen.findByRole("button", { name: /1 finished module/ });
        expect(toggle).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByText("1. Alpha, 2 subtasks merged")).not.toBeInTheDocument();
        await user.click(toggle);
        expect(toggle).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByText("1. Alpha, 2 subtasks merged")).toBeInTheDocument();
    });

    it("shows open modules numbered by order with progress and a status chip", async () => {
        renderPage();
        const beta = await screen.findByRole("button", { name: /^Beta/ });
        expect(beta).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByText("2")).toBeInTheDocument();
        expect(screen.getByText("1 of 3 merged")).toBeInTheDocument();
        expect(within(beta.closest("li")).getByText("Needs you", { selector: ".module-meta .chip" })).toBeInTheDocument();
    });

    it("labels each subtask of an open module", async () => {
        renderPage();
        await screen.findByRole("button", { name: /^Beta/ });
        const list = screen.getByRole("list", { name: "Subtasks of Beta" });
        expect(within(list).getByRole("link", { name: "1. Beta one" })).toHaveAttribute("href", "#/tasks/b1");
        expect(within(list).getByText("Merged")).toBeInTheDocument();
        expect(within(list).getByText("Needs you")).toBeInTheDocument();
        expect(within(list).getByText("Waiting for subtask 2")).toBeInTheDocument();
        expect(within(list).getAllByText("Feature")).toHaveLength(3);
        expect(within(list).getAllByText("2 acceptance criteria")).toHaveLength(3);
    });

    it("says a waiting module waits for the module it depends on, and opens on demand", async () => {
        const user = userEvent.setup();
        renderPage();
        const gamma = await screen.findByRole("button", { name: /^Gamma/ });
        expect(screen.getByText("Waits for Beta")).toBeInTheDocument();
        expect(gamma).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByText("Gamma one")).not.toBeInTheDocument();
        await user.click(gamma);
        expect(gamma).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByRole("link", { name: /Gamma one/ })).toBeInTheDocument();
        expect(screen.getByText("To Do", { selector: ".subtask-row .chip" })).toBeInTheDocument();
    });

    it("collapses an open module when its header is pressed again", async () => {
        const user = userEvent.setup();
        renderPage();
        const beta = await screen.findByRole("button", { name: /^Beta/ });
        await user.click(beta);
        expect(beta).toHaveAttribute("aria-expanded", "false");
        expect(screen.queryByRole("link", { name: /Beta one/ })).not.toBeInTheDocument();
    });

    it("lists single subtasks with the next one and a link to add one", async () => {
        renderPage();
        const section = await screen.findByRole("region", { name: "Single subtasks" });
        expect(within(section).getByRole("link", { name: "Loose task" })).toHaveAttribute("href", "#/tasks/loose1");
        expect(within(section).getByText("Next up")).toBeInTheDocument();
        expect(within(section).getByRole("link", { name: "Add a single subtask" }))
            .toHaveAttribute("href", "#/new-task?project=p1");
    });

    it("says when a project is off", async () => {
        mockApi(defaultRoutes({ "/api/projects": json([{ ...project, state: "paused" }]) }));
        renderPage();
        expect(await screen.findByText("This project is off, so nothing starts by itself.")).toBeInTheDocument();
        expect(screen.getByText("Off")).toBeInTheDocument();
    });

    it("says there are no modules or single subtasks when there are none", async () => {
        mockApi(defaultRoutes({
            "/api/projects/p1/modules": json([]),
            "/api/tasks?project=p1": json({ todo: [], build: [], validation: [], in_pr: [], on_hold: [] }),
        }));
        renderPage();
        expect(await screen.findByText("No modules yet.")).toBeInTheDocument();
        expect(await screen.findByText("No single subtasks.")).toBeInTheDocument();
    });

    it("shows the API error when modules cannot load", async () => {
        mockApi(defaultRoutes({ "/api/projects/p1/modules": json({ error: "Modules are down" }, 500) }));
        renderPage();
        expect(await screen.findByRole("alert")).toHaveTextContent("Modules are down");
    });

    it("says the project is missing when no project has the id", async () => {
        mockApi(defaultRoutes({ "/api/projects": json([]) }));
        renderPage();
        expect(await screen.findByText("No project has this id.")).toBeInTheDocument();
    });

    it("shows the API error when projects cannot load", async () => {
        mockApi(defaultRoutes({ "/api/projects": json({ error: "Projects are down" }, 503) }));
        renderPage();
        expect(await screen.findByRole("alert")).toHaveTextContent("Projects are down");
    });

    it("uses the module's own subtasks while the task list has not loaded", async () => {
        const moduleWithTasks = [{
            ...modules[1],
            tasks: [subtask({ id: "fallback", title: "Fallback subtask", module_position: 1, column: "todo" })],
        }];
        mockApi(defaultRoutes({
            "/api/projects/p1/modules": json(moduleWithTasks),
            "/api/tasks?project=p1": json({ error: "Tasks are slow" }, 500),
        }));
        renderPage();
        await waitFor(() => expect(screen.getByRole("link", { name: "1. Fallback subtask" })).toBeInTheDocument());
        expect(screen.getByRole("alert")).toHaveTextContent("Tasks are slow");
    });
});
