import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePoll } from "../../src/ui/use-poll.js";

function setVisibility(value) {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
}

describe("usePoll", () => {
    afterEach(() => {
        cleanup();
        setVisibility("visible");
        vi.restoreAllMocks();
    });

    it("loads at once and then again on each interval", async () => {
        const load = vi.fn(async () => `answer ${load.mock.calls.length}`);
        const { result } = renderHook(() => usePoll(load, { intervalMs: 20 }));
        expect(result.current.isLoading).toBe(true);
        await waitFor(() => expect(result.current.data).toMatch(/^answer \d+$/));
        expect(result.current.isLoading).toBe(false);
        await waitFor(() => expect(load.mock.calls.length).toBeGreaterThanOrEqual(2));
    });

    it("keeps the last data and reports the message when a reload fails", async () => {
        const load = vi.fn()
            .mockResolvedValueOnce("good")
            .mockRejectedValueOnce(new Error("Down for a while"));
        const { result } = renderHook(() => usePoll(load, { intervalMs: 60000 }));
        await waitFor(() => expect(result.current.data).toBe("good"));
        await act(() => result.current.reload());
        await waitFor(() => expect(result.current.error).toBe("Down for a while"));
        expect(result.current.data).toBe("good");
    });

    it("reports an error before any data", async () => {
        const load = vi.fn().mockRejectedValue(new Error("No"));
        const { result } = renderHook(() => usePoll(load, { intervalMs: 60000 }));
        await waitFor(() => expect(result.current.error).toBe("No"));
        expect(result.current.data).toBeNull();
        expect(result.current.isLoading).toBe(false);
    });

    it("does not start a second request while one is running", async () => {
        let finish;
        const load = vi.fn(() => new Promise((resolve) => {
            finish = resolve;
        }));
        const { result } = renderHook(() => usePoll(load, { intervalMs: 5 }));
        await new Promise((resolve) => {
            setTimeout(resolve, 30);
        });
        expect(load).toHaveBeenCalledTimes(1);
        await act(async () => finish("done"));
        await waitFor(() => expect(result.current.data).toBe("done"));
    });

    it("runs once more after a reload that arrived during a request", async () => {
        const answers = [];
        const load = vi.fn(() => new Promise((resolve) => {
            answers.push(resolve);
        }));
        const { result } = renderHook(() => usePoll(load, { intervalMs: 60000 }));
        expect(load).toHaveBeenCalledTimes(1);
        act(() => result.current.reload());
        expect(load).toHaveBeenCalledTimes(1);
        await act(async () => answers[0]("one"));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await act(async () => answers[1]("two"));
        await waitFor(() => expect(result.current.data).toBe("two"));
    });

    it("does not poll while the tab is hidden, and reloads when it shows again", async () => {
        const load = vi.fn().mockResolvedValue("x");
        const { result } = renderHook(() => usePoll(load, { intervalMs: 5 }));
        await waitFor(() => expect(result.current.data).toBe("x"));
        setVisibility("hidden");
        const before = load.mock.calls.length;
        await new Promise((resolve) => {
            setTimeout(resolve, 30);
        });
        expect(load.mock.calls).toHaveLength(before);
        setVisibility("visible");
        await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(before));
    });

    it("waits while paused and loads when unpaused", async () => {
        const load = vi.fn().mockResolvedValue("x");
        const { result, rerender } = renderHook(({ paused }) => usePoll(load, { intervalMs: 60000, isPaused: paused }), {
            initialProps: { paused: true },
        });
        expect(load).not.toHaveBeenCalled();
        expect(result.current.isLoading).toBe(true);
        rerender({ paused: false });
        await waitFor(() => expect(result.current.data).toBe("x"));
    });

    it("does not reload when the tab shows again while paused", async () => {
        const load = vi.fn().mockResolvedValue("x");
        const { result } = renderHook(() => usePoll(load, { intervalMs: 60000, isPaused: true }));
        setVisibility("visible");
        await new Promise((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(load).not.toHaveBeenCalled();
        expect(result.current.isLoading).toBe(true);
    });

    it("drops answers for older deps and starts again for the new ones", async () => {
        const answers = {};
        const load = vi.fn((tag) => new Promise((resolve) => {
            answers[tag] = resolve;
        }));
        const loader = () => load("old");
        const { result, rerender } = renderHook(({ key }) => usePoll(() => (key === "old" ? loader() : load("new")), {
            intervalMs: 60000,
            deps: [key],
        }), { initialProps: { key: "old" } });
        rerender({ key: "new" });
        await act(async () => answers.new("fresh"));
        await waitFor(() => expect(result.current.data).toBe("fresh"));
        await act(async () => answers.old("stale"));
        expect(result.current.data).toBe("fresh");
    });

    it("hides data from another set of deps while the new one loads", async () => {
        const load = vi.fn().mockResolvedValueOnce("shelf").mockReturnValueOnce(new Promise(() => {}));
        const { result, rerender } = renderHook(({ id }) => usePoll(load, { intervalMs: 60000, deps: [id] }), {
            initialProps: { id: "a" },
        });
        await waitFor(() => expect(result.current.data).toBe("shelf"));
        rerender({ id: "b" });
        expect(result.current.data).toBeNull();
        expect(result.current.isLoading).toBe(true);
    });

    it("stops its timer when unmounted", async () => {
        const load = vi.fn().mockResolvedValue("x");
        const { result, unmount } = renderHook(() => usePoll(load, { intervalMs: 5 }));
        await waitFor(() => expect(result.current.data).toBe("x"));
        unmount();
        const count = load.mock.calls.length;
        await new Promise((resolve) => {
            setTimeout(resolve, 25);
        });
        expect(load.mock.calls).toHaveLength(count);
    });
});
