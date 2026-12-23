import { describe, expect, it } from "vitest";
import { clockText, dayClockText, rangeText, tickText } from "../../src/ui/report-time.js";

const local = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

describe("times in the morning report", () => {
    it.each([[0, 5, "12:05 AM"], [3, 35, "3:35 AM"], [12, 0, "12:00 PM"], [21, 54, "9:54 PM"]])("writes %i:%i with AM or PM", (hour, minute, text) => {
        expect(clockText(local(23, hour, minute))).toBe(text);
    });

    it("leaves out the minutes on the full hour of an axis", () => {
        expect(tickText(local(23, 15))).toBe("3 PM");
        expect(tickText(local(23, 15, 15))).toBe("3:15 PM");
    });

    it("adds the date", () => {
        expect(dayClockText(local(23, 3, 35))).toBe("23 Dec, 3:35 AM");
        expect(dayClockText(new Date(local(23, 3, 35)).toISOString())).toBe("23 Dec, 3:35 AM");
    });

    it("writes a range, with a second date only on another day", () => {
        const start = local(23, 3, 35);
        expect(rangeText({ start, end: local(23, 22, 14), isOpen: false })).toBe("23 Dec, 3:35 AM to 10:14 PM");
        expect(rangeText({ start, end: local(24, 1), isOpen: false })).toBe("23 Dec, 3:35 AM to 24 Dec, 1:00 AM");
        expect(rangeText({ start, end: local(23, 9), isOpen: true })).toBe("23 Dec, 3:35 AM to now");
    });
});
