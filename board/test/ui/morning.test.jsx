import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { greeting, isReportDue, markSeen, morningOf, readSeen } from "../../src/ui/morning.js";

const local = (day, hour) => new Date(2026, 11, day, hour, 30);
const START = local(23, 2).toISOString();

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the first visit of the day", () => {
    it("starts a day at 5 in the morning", () => {
        expect(morningOf(local(23, 4))).toBeNull();
        expect(morningOf(local(23, 5))).toBe("2026-12-23");
    });

    it("greets by the time of day", () => {
        expect([3, 8, 13, 19].map((hour) => greeting(local(23, hour)))).toEqual(["Good evening", "Good morning", "Good afternoon", "Good evening"]);
    });

    it("is due once a day, after three hours of the run", () => {
        expect(isReportDue(local(23, 9), START, {})).toBe(true);
        expect(isReportDue(local(23, 9), START, { day: "2026-12-23" })).toBe(false);
        expect(isReportDue(local(24, 9), START, { day: "2026-12-23" })).toBe(true);
        expect(isReportDue(local(23, 5), local(23, 3).toISOString(), {})).toBe(false);
        expect(isReportDue(local(23, 4), START, {})).toBe(false);
        expect(isReportDue(local(23, 9), null, {})).toBe(false);
    });

    it("remembers what was seen, but not during the night", () => {
        markSeen(local(23, 3), 5);
        expect(readSeen()).toEqual({});
        markSeen(local(23, 9), 5);
        expect(readSeen()).toEqual({ day: "2026-12-23", until: 5 });
        markSeen(local(24, 9));
        expect(readSeen()).toEqual({ day: "2026-12-24", until: 5 });
    });

    it("works without storage", () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
        expect(readSeen()).toEqual({});
        expect(() => markSeen(local(23, 9), 5)).not.toThrow();
    });
});
