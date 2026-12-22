import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutopilotCard } from "../../src/ui/components/AutopilotCard.jsx";
import { Chip } from "../../src/ui/components/Chip.jsx";
import { ErrorNote } from "../../src/ui/components/ErrorNote.jsx";
import { KeyDialog } from "../../src/ui/components/KeyDialog.jsx";
import { ProgressBar } from "../../src/ui/components/ProgressBar.jsx";
import { Switch } from "../../src/ui/components/Switch.jsx";

afterEach(() => {
    cleanup();
    window.localStorage.clear();
});

describe("small components", () => {
    it("renders a chip of a known kind and falls back to wait", () => {
        const { rerender } = render(<Chip kind="you">Needs you</Chip>);
        expect(screen.getByText("Needs you")).toHaveClass("chip", "chip-you");
        rerender(<Chip kind="nonsense">Odd</Chip>);
        expect(screen.getByText("Odd")).toHaveClass("chip-wait");
        rerender(<Chip>Default</Chip>);
        expect(screen.getByText("Default")).toHaveClass("chip-wait");
    });

    it("draws one segment per entry", () => {
        const { container } = render(<ProgressBar segments={["ok", "run", "wait"]} />);
        const segments = container.querySelectorAll(".progress-seg");
        expect(segments).toHaveLength(3);
        expect(segments[1]).toHaveClass("progress-run");
        expect(render(<ProgressBar />).container.querySelectorAll(".progress-seg")).toHaveLength(0);
    });

    it("toggles a switch and reports the new value", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<Switch checked={false} onChange={onChange} label="Off" ariaLabel="Alpha Shop is off" />);
        const toggle = screen.getByRole("switch", { name: "Alpha Shop is off" });
        await user.click(toggle);
        expect(onChange).toHaveBeenCalledWith(true);
        expect(screen.getByText("Off")).toBeInTheDocument();
    });

    it("keeps a disabled switch from changing", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        render(<Switch checked onChange={onChange} label="On" disabled />);
        await user.click(screen.getByRole("switch", { name: "On" }));
        expect(onChange).not.toHaveBeenCalled();
    });

    it("shows an error message only when there is one", () => {
        const { container, rerender } = render(<ErrorNote message="" />);
        expect(container).toBeEmptyDOMElement();
        rerender(<ErrorNote message="Nope" />);
        expect(screen.getByRole("alert")).toHaveTextContent("Nope");
    });

    it("lists the Autopilot facts", () => {
        render(<AutopilotCard />);
        const card = screen.getByRole("region", { name: "Autopilot" });
        expect(within(card).getAllByRole("listitem")).toHaveLength(7);
        expect(within(card).getByText("Merges into the integration branch, never into main. Main is always yours to merge.")).toBeInTheDocument();
        expect(card).not.toHaveTextContent("usage limit");
    });
});

describe("KeyDialog", () => {
    it("renders nothing while closed", () => {
        render(<KeyDialog open={false} onClose={() => {}} />);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("never shows a saved key and says whether one is saved", async () => {
        window.localStorage.setItem("batman-board-key", "very-secret");
        render(<KeyDialog open onClose={() => {}} />);
        const input = screen.getByLabelText("Board key", { selector: "input" });
        expect(input).toHaveValue("");
        expect(input).toHaveAttribute("type", "password");
        expect(screen.getByText("A key is saved in this browser.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
    });

    it("saves nothing while the field is blank", async () => {
        const user = userEvent.setup();
        render(<KeyDialog open onClose={() => {}} />);
        expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
        await user.type(screen.getByLabelText("Board key", { selector: "input" }), "   ");
        expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
        expect(screen.getByText("No key is saved in this browser.")).toBeInTheDocument();
    });

    it("removes the saved key", async () => {
        const user = userEvent.setup();
        window.localStorage.setItem("batman-board-key", "x");
        const onClose = vi.fn();
        render(<KeyDialog open onClose={onClose} />);
        await user.click(screen.getByRole("button", { name: "Remove" }));
        expect(window.localStorage.getItem("batman-board-key")).toBeNull();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it("closes on Escape, on Cancel and on the backdrop", async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const { container } = render(<KeyDialog open onClose={onClose} />);
        await user.keyboard("{Escape}");
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        await user.click(container.querySelector(".modal-backdrop"));
        expect(onClose).toHaveBeenCalledTimes(3);
    });
});
