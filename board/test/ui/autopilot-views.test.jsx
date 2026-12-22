import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutopilotCard } from "../../src/ui/components/AutopilotCard.jsx";
import { CardFace } from "../../src/ui/components/CardFace.jsx";
import { SelectionBar } from "../../src/ui/components/SelectionBar.jsx";
import { eventText } from "../../src/ui/components/TaskTimeline.jsx";
import { setAutopilot } from "../../src/ui/api.js";
import ModulesPage from "../../src/ui/pages/ModulesPage.jsx";
import { fixtures, stubApi } from "./fetch-mock.js";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
});

const actions = { isDragging: false };
const open = { id: "k1", title: "Keyed card", column: "todo", run_status: "idle", merged_at: null, autopilot: false };

describe("CardFace selection", () => {
    it("does not pass a press on its checkbox up to a drag", () => {
        const onPointerDown = vi.fn();
        const onToggle = vi.fn();
        render(
            <div onPointerDown={onPointerDown}>
                <CardFace
                    card={open}
                    actions={actions}
                    beginDrag={() => () => {}}
                    selection={{ selecting: true, checked: false, onToggle }}
                />
            </div>,
        );
        const box = screen.getByRole("checkbox", { name: "Select Keyed card" });
        fireEvent.pointerDown(box);
        expect(onPointerDown).not.toHaveBeenCalled();
        fireEvent.click(box);
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it("shows no checkbox outside select mode or on a merged card", () => {
        const { rerender } = render(<CardFace card={open} actions={actions} beginDrag={() => () => {}} selection={{ selecting: false }} />);
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
        rerender(<CardFace card={{ ...open, column: "in_pr", run_status: "done", merged_at: "2026-12-01T00:00:00Z" }} actions={actions} beginDrag={() => () => {}} selection={{ selecting: true, checked: false, onToggle: () => {} }} />);
        expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    });
});

describe("CardFace layout", () => {
    it("puts the checkbox on the path line and the Autopilot off note below the title", () => {
        const card = { ...open, autopilot: false };
        const { container } = render(
            <CardFace card={card} info={{ path: "Tickets, 3 of 4" }} actions={actions} beginDrag={() => () => {}} selection={{ selecting: true, checked: false, onToggle: () => {} }} />,
        );
        const top = container.querySelector(".board-card-top");
        expect(within(top).getByText("Tickets, 3 of 4")).toBeInTheDocument();
        expect(within(top).getByRole("checkbox", { name: "Select Keyed card" })).toBeInTheDocument();
        const title = container.querySelector(".board-card-title");
        const note = screen.getByText("Autopilot off");
        expect(title.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(top.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
});

describe("SelectionBar", () => {
    it("shows the result line inside the bar, next to the count", () => {
        render(<SelectionBar count={2} saving={false} status="Autopilot turned off for 2 subtasks." onSelectVisible={() => {}} onTurnOn={() => {}} onTurnOff={() => {}} onDone={() => {}} />);
        const bar = screen.getByRole("region", { name: "Selected cards" });
        expect(within(bar).getByRole("status")).toHaveTextContent("Autopilot turned off for 2 subtasks.");
        expect(within(bar).getByText("2 selected")).toBeInTheDocument();
    });

    it("disables turning on and off while saving, and calls each action", () => {
        const handlers = { onSelectVisible: vi.fn(), onTurnOn: vi.fn(), onTurnOff: vi.fn(), onDone: vi.fn() };
        const { rerender } = render(<SelectionBar count={2} saving={false} {...handlers} />);
        screen.getByRole("button", { name: "Select all shown" }).click();
        screen.getByRole("button", { name: "Turn Autopilot off" }).click();
        screen.getByRole("button", { name: "Done" }).click();
        expect(handlers.onSelectVisible).toHaveBeenCalled();
        expect(handlers.onTurnOff).toHaveBeenCalled();
        expect(handlers.onDone).toHaveBeenCalled();
        rerender(<SelectionBar count={2} saving {...handlers} />);
        expect(screen.getByRole("button", { name: "Turn Autopilot on" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Select all shown" })).toBeDisabled();
    });
});

describe("modules subtask rows", () => {
    it("say Autopilot off before the chip on open subtasks that have it off", async () => {
        const subtask = {
            id: "s1", title: "Manual step", project_id: "shelf", module_id: "m1", module_position: 1, column: "todo",
            run_status: "idle", merged_at: null, autopilot: false, attempt: 0, retry_limit: 3, blocker: null,
        };
        stubApi({
            "GET /projects": fixtures.projects,
            "GET /projects/shelf/modules": fixtures.modules.shelf,
            "GET /projects/desk/modules": fixtures.modules.desk,
            "GET /tasks": { todo: [subtask], build: [], validation: [], in_pr: [], on_hold: [] },
            "GET /status": { next: null },
        });
        render(<ModulesPage params={{ project: "shelf" }} />);
        const row = (await screen.findByRole("link", { name: /Manual step/ })).closest("li");
        expect(within(row).getByText("Autopilot off")).toBeInTheDocument();
    });
});

describe("text and API", () => {
    it("adds the fact about turning it on or off", () => {
        render(<AutopilotCard />);
        expect(screen.getByText("You can turn it on or off for one subtask, for the cards you select, or for a whole project.")).toBeInTheDocument();
    });

    it("shows the summary of an autopilot event as its title", () => {
        expect(eventText({ kind: "autopilot", summary: "Autopilot turned on", details: {} })).toEqual({ title: "Autopilot turned on" });
        expect(eventText({ kind: "autopilot", details: {} })).toEqual({ title: "Event" });
    });

    it("posts the flag and only the ids it was given", async () => {
        const fetchMock = stubApi({ "POST /projects/shelf/autopilot": { changed: 0 } });
        await setAutopilot("shelf", true);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ autopilot: true });
        await setAutopilot("shelf", false, ["t1"]);
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ autopilot: false, task_ids: ["t1"] });
    });
});
