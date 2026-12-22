import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHeightVariable } from "../../src/ui/use-height-variable.js";

const VARIABLE = "--test-top-height";

// A stand-in ResizeObserver: tests call `trigger()` to act as if the element resized.
function installFakeResizeObserver() {
    const instances = [];
    class FakeResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.observed = [];
            this.disconnect = vi.fn(() => { this.observed = []; });
            instances.push(this);
        }

        observe(target) { this.observed.push(target); }

        trigger() { this.callback([], this); }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    return instances;
}

describe("useHeightVariable", () => {
    let element;
    let height;

    beforeEach(() => {
        height = 64;
        element = document.createElement("div");
        element.getBoundingClientRect = () => ({ height });
        document.documentElement.style.removeProperty(VARIABLE);
    });

    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        document.documentElement.style.removeProperty(VARIABLE);
    });

    it("writes the element's height in px to the variable and keeps it current", () => {
        const instances = installFakeResizeObserver();
        const ref = { current: element };
        renderHook(() => useHeightVariable(ref, VARIABLE));

        expect(instances).toHaveLength(1);
        expect(instances[0].observed).toEqual([element]);

        instances[0].trigger();
        expect(document.documentElement.style.getPropertyValue(VARIABLE)).toBe("64px");

        height = 96.5;
        instances[0].trigger();
        expect(document.documentElement.style.getPropertyValue(VARIABLE)).toBe("96.5px");
    });

    it("disconnects and removes the variable on unmount", () => {
        const instances = installFakeResizeObserver();
        const ref = { current: element };
        const { unmount } = renderHook(() => useHeightVariable(ref, VARIABLE));
        instances[0].trigger();
        expect(document.documentElement.style.getPropertyValue(VARIABLE)).toBe("64px");

        unmount();
        expect(instances[0].disconnect).toHaveBeenCalledTimes(1);
        expect(document.documentElement.style.getPropertyValue(VARIABLE)).toBe("");
    });

    it("does nothing when ResizeObserver does not exist", () => {
        vi.stubGlobal("ResizeObserver", undefined);
        const ref = { current: element };
        const { unmount } = renderHook(() => useHeightVariable(ref, VARIABLE));
        expect(document.documentElement.style.getPropertyValue(VARIABLE)).toBe("");
        expect(() => unmount()).not.toThrow();
        expect(document.documentElement.style.getPropertyValue(VARIABLE)).toBe("");
    });
});
