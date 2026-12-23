import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GatesCard } from "../../src/ui/components/report/GatesCard.jsx";
import { gateColumns, gateSummary } from "../../src/ui/report-gates.js";

const NOW = "2026-12-23T05:00:00.000Z";
const condition = (metric, actual, threshold, ok = true) => ({ metric, actual, threshold, ok });
const row = (status, conditions = [], more = {}) => ({
    id: "shelf", name: "Shelf", mainGate: { status: "passed" },
    gate: status ? { status, checked_at: "2026-12-23T04:00:00.000Z", url: null, conditions } : null, ...more,
});
const measure = (columns, metric) => columns[0].measures.find((item) => item.metric === metric);

afterEach(cleanup);

describe("Sonar gates in the report", () => {
    it("shows each measure with its limit, and ratings as letters", () => {
        const columns = gateColumns([row("passed", [condition("new_coverage", "88.2", "80"), condition("new_security_rating", "1", "1")])]);
        expect(columns[0]).toMatchObject({ label: "Passed", tone: "ok", checked: expect.stringMatching(/^Checked 23 Dec, \d+:\d\d [AP]M$/), main: "Main branch: passed" });
        expect(measure(columns, "new_coverage")).toMatchObject({ value: "88.2%", limit: "at least 80%", isFailed: false });
        expect(measure(columns, "new_security_rating")).toMatchObject({ value: "A", limit: "needs A" });
    });

    it("says what wasn't recorded instead of guessing", () => {
        const columns = gateColumns([row("passed", [condition("new_security_rating", "9", "1"), condition("new_coverage", null, "80")])]);
        expect(measure(columns, "new_coverage").value).toBe("Not recorded");
        expect(measure(columns, "new_reliability_rating").value).toBe("Not recorded");
        expect(measure(columns, "new_security_rating").value).toBe("9");
    });

    it("keeps a failed measure it doesn't know", () => {
        const columns = gateColumns([row("failed", [condition("new_violations", "3", "0", false)])]);
        expect(measure(columns, "new_violations")).toEqual({ metric: "new_violations", label: "new_violations", value: "3", limit: "limit 0", isFailed: true });
    });

    it("has no measures before the first check", () => {
        expect(gateColumns([row(null)])[0]).toMatchObject({ label: "Not checked yet", checked: null, measures: [] });
        expect(gateColumns([row("none", [condition("new_coverage", "1", "80", false)])])[0].measures).toEqual([]);
        expect(gateColumns([row("passed")])[0].measures).toEqual([]);
    });

    it("sums up the projects", () => {
        expect(gateSummary([row(null)])).toBe("Not checked yet");
        expect(gateSummary([row("passed"), row("failed")])).toBe("1 of 2 passed");
        expect(gateSummary([row("passed"), row(null)])).toBe("1 of 1 passed, 1 not checked yet");
    });

    it("links to Sonar when the board has the address", () => {
        const gate = { status: "passed", checked_at: NOW, url: "https://sonar.example/shelf", conditions: [] };
        render(<GatesCard rows={[row("passed", [], { gate })]} />);
        expect(screen.getByRole("link", { name: "Open in Sonar" }).getAttribute("href")).toBe("https://sonar.example/shelf");
    });
});
