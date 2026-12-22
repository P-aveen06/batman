import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectAutopilot } from "../../src/ui/components/ProjectAutopilot.jsx";
import { ProjectHeader } from "../../src/ui/components/ProjectHeader.jsx";
import ProjectsPage from "../../src/ui/pages/ProjectsPage.jsx";
import { fixtures, stubApi } from "./fetch-mock.js";

const project = (open, autopilot, extra = {}) => ({
    id: "shelf", name: "Alpha Shop", repo: "owner/shelf", state: "running",
    counts: { modules: 0, modules_done: 0, tasks: open, merged: 0, todo: open, active: 0, needs_you: 0, open, autopilot },
    ...extra,
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
});

describe("ProjectAutopilot", () => {
    it("is on, with the line, when every open subtask is on", () => {
        render(<ProjectAutopilot project={project(3, 3)} />);
        const toggle = screen.getByRole("switch", { name: "Autopilot for all subtasks in Alpha Shop" });
        expect(toggle).toBeChecked();
        expect(screen.getByText("On for all 3 open subtasks")).toBeInTheDocument();
    });

    it("is off when none is on, and turns every open subtask on when clicked", async () => {
        const user = userEvent.setup();
        const onChanged = vi.fn();
        window.localStorage.setItem("batman-board-key", "k");
        const fetchMock = stubApi({ "POST /projects/shelf/autopilot": { ok: true, changed: 3 } });
        render(<ProjectAutopilot project={project(3, 0)} onChanged={onChanged} />);
        expect(screen.getByText("Off for all 3 open subtasks")).toBeInTheDocument();
        await user.click(screen.getByRole("switch", { name: /Autopilot for all subtasks/ }));
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        const [, options] = fetchMock.mock.calls.find(([url]) => url === "/api/projects/shelf/autopilot");
        expect(options.headers.Authorization).toBe("Bearer k");
        expect(JSON.parse(options.body)).toEqual({ autopilot: true });
    });

    it("shows a mixed state as unchecked and turns it off when clicked while on", async () => {
        const user = userEvent.setup();
        const fetchMock = stubApi({ "POST /projects/shelf/autopilot": { changed: 2 } });
        render(<ProjectAutopilot project={project(3, 1)} />);
        const toggle = screen.getByRole("switch", { name: /Autopilot for all subtasks/ });
        expect(toggle).not.toBeChecked();
        expect(screen.getByText("On for 1 of 3 open subtasks")).toBeInTheDocument();
        await user.click(toggle);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/projects/shelf/autopilot", expect.objectContaining({ method: "POST" })));
        const [, options] = fetchMock.mock.calls.find(([url]) => url === "/api/projects/shelf/autopilot");
        expect(JSON.parse(options.body)).toEqual({ autopilot: true });
    });

    it("is disabled with no open subtasks", () => {
        render(<ProjectAutopilot project={project(0, 0)} />);
        expect(screen.getByText("No open subtasks")).toBeInTheDocument();
        expect(screen.getByRole("switch", { name: /Autopilot for all subtasks/ })).toBeDisabled();
    });

    it("shows the error when the save fails and does not reload", async () => {
        const user = userEvent.setup();
        const onChanged = vi.fn();
        stubApi({ "POST /projects/shelf/autopilot": { __status: 400, body: { error: "Unknown subtask" } } });
        render(<ProjectAutopilot project={project(2, 0)} onChanged={onChanged} />);
        await user.click(screen.getByRole("switch", { name: /Autopilot for all subtasks/ }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Unknown subtask");
        expect(onChanged).not.toHaveBeenCalled();
    });
});

describe("where the switches show", () => {
    it("labels the project switch and puts Autopilot under it on each project card", async () => {
        stubApi({
            "GET /projects": [{ ...fixtures.projects[0], counts: { ...fixtures.projects[0].counts, open: 20, autopilot: 20 } }],
            "GET /projects/shelf/modules": fixtures.modules.shelf,
            "GET /tasks": fixtures.tasks,
        });
        render(<ProjectsPage params={{}} />);
        const card = await screen.findByRole("article", { name: "Alpha Shop" });
        expect(within(card).getByText("Project on")).toBeInTheDocument();
        expect(within(card).getByRole("switch", { name: "Alpha Shop is on" })).toBeChecked();
        expect(within(card).getByText("On for all 20 open subtasks")).toBeInTheDocument();
    });

    it("puts Autopilot in the project header and reloads through onChanged", async () => {
        const user = userEvent.setup();
        const onChanged = vi.fn();
        stubApi({ "POST /projects/shelf/autopilot": { changed: 3 } });
        render(<ProjectHeader project={project(3, 0)} view="modules" onChanged={onChanged} />);
        await user.click(screen.getByRole("switch", { name: /Autopilot for all subtasks/ }));
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(screen.getByRole("link", { name: "Board" })).toBeInTheDocument();
    });
});
