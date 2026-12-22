import "@testing-library/jest-dom/vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { autopilotChecked, autopilotLine, changedText, isAutopilotOff, isOpenCard } from "../../src/ui/autopilot-model.js";
import { addVisible, liveSelection, toggleId } from "../../src/ui/selection-model.js";
import { useSelection } from "../../src/ui/use-selection.js";

afterEach(cleanup);

const card = (overrides) => ({ id: "c", column: "todo", run_status: "idle", merged_at: null, autopilot: true, ...overrides });

describe("open cards and the autopilot state", () => {
    it("counts a card as open until it is merged", () => {
        expect(isOpenCard(card({}))).toBe(true);
        expect(isOpenCard(card({ column: "in_pr", run_status: "running" }))).toBe(true);
        expect(isOpenCard(card({ column: "in_pr", run_status: "done" }))).toBe(false);
        expect(isOpenCard(card({ merged_at: "2026-12-01T00:00:00Z" }))).toBe(false);
    });

    it("says autopilot is off only for open cards that have it off", () => {
        expect(isAutopilotOff(card({ autopilot: false }))).toBe(true);
        expect(isAutopilotOff(card({ autopilot: true }))).toBe(false);
        expect(isAutopilotOff(card({ autopilot: false, column: "in_pr", run_status: "done" }))).toBe(false);
    });

    it("checks the project switch only when every open subtask is on", () => {
        expect(autopilotChecked({ open: 3, autopilot: 3 })).toBe(true);
        expect(autopilotChecked({ open: 3, autopilot: 1 })).toBe(false);
        expect(autopilotChecked({ open: 0, autopilot: 0 })).toBe(false);
    });

    it("writes the line for every state, with the right grammar", () => {
        expect(autopilotLine({ open: 0, autopilot: 0 })).toBe("No open subtasks");
        expect(autopilotLine({ open: 3, autopilot: 3 })).toBe("On for all 3 open subtasks");
        expect(autopilotLine({ open: 1, autopilot: 1 })).toBe("On for the 1 open subtask");
        expect(autopilotLine({ open: 3, autopilot: 0 })).toBe("Off for all 3 open subtasks");
        expect(autopilotLine({ open: 1, autopilot: 0 })).toBe("Off for the 1 open subtask");
        expect(autopilotLine({ open: 5, autopilot: 2 })).toBe("On for 2 of 5 open subtasks");
    });

    it("says what the save changed", () => {
        expect(changedText(true, 0)).toBe("No subtask needed a change.");
        expect(changedText(true, 1)).toBe("Autopilot turned on for 1 subtask.");
        expect(changedText(false, 4)).toBe("Autopilot turned off for 4 subtasks.");
    });
});

describe("selection model", () => {
    it("toggles one id without touching the others", () => {
        const once = toggleId(new Set(["a"]), "b");
        expect([...once]).toEqual(["a", "b"]);
        expect([...toggleId(once, "a")]).toEqual(["b"]);
    });

    it("drops selected ids that are no longer open, and returns the same set when none is dropped", () => {
        const ids = new Set(["a", "b", "gone"]);
        const cards = [card({ id: "a" }), card({ id: "b", merged_at: "2026-12-01T00:00:00Z" })];
        expect([...liveSelection(ids, cards)]).toEqual(["a"]);
        const keep = new Set(["a"]);
        expect(liveSelection(keep, [card({ id: "a" })])).toBe(keep);
    });

    it("adds only the open cards among those shown", () => {
        const shown = [card({ id: "a" }), card({ id: "m", column: "in_pr", run_status: "done" })];
        expect([...addVisible(new Set(["z"]), shown)]).toEqual(["z", "a"]);
    });
});

describe("useSelection", () => {
    it("keeps the picks when the cards are polled again, and drops a card once it is merged", () => {
        const first = [card({ id: "a" }), card({ id: "b" })];
        const { result, rerender } = renderHook(({ cards }) => useSelection(cards), { initialProps: { cards: first } });
        act(() => {
            result.current.toggleSelecting();
            result.current.toggle("a");
            result.current.toggle("b");
        });
        rerender({ cards: [card({ id: "a" }), card({ id: "b" })] });
        expect([...result.current.selected]).toEqual(["a", "b"]);
        rerender({ cards: [card({ id: "a" }), card({ id: "b", merged_at: "2026-12-01T00:00:00Z" })] });
        expect([...result.current.selected]).toEqual(["a"]);
    });

    it("leaves select mode and clears the picks when it is switched off", () => {
        const { result } = renderHook(() => useSelection([card({ id: "a" })]));
        act(() => {
            result.current.toggleSelecting();
            result.current.toggle("a");
        });
        expect(result.current.selecting).toBe(true);
        act(() => result.current.toggleSelecting());
        expect(result.current.selecting).toBe(false);
        expect(result.current.selected.size).toBe(0);
    });
});
