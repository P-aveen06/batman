import { dayClockText } from "./report-time.js";
import { gateView, mainLine, NOT_RECORDED } from "./run-log-model.js";

const RATINGS = ["A", "B", "C", "D", "E"];
const percent = (value) => `${Number(value)}%`;
const rating = (value) => RATINGS[Number(value) - 1] ?? String(value);

// Sonar's measures for new code, how each one reads, and how its limit is put in words.
const MEASURES = [
    { metric: "new_coverage", label: "Test coverage", show: percent, limit: "at least" },
    { metric: "new_duplicated_lines_density", label: "Duplicated lines", show: percent, limit: "at most" },
    { metric: "new_security_hotspots_reviewed", label: "Security hotspots reviewed", show: percent, limit: "at least" },
    { metric: "new_security_rating", label: "Security", show: rating, limit: "needs" },
    { metric: "new_reliability_rating", label: "Reliability", show: rating, limit: "needs" },
    { metric: "new_maintainability_rating", label: "Maintainability", show: rating, limit: "needs" },
];
const KNOWN = new Set(MEASURES.map((measure) => measure.metric));

function measureRow({ metric, label, show, limit }, condition) {
    if (!condition || condition.actual == null) return { metric, label, value: NOT_RECORDED, limit: null, isFailed: condition?.ok === false };
    return { metric, label, value: show(condition.actual), limit: `${limit} ${show(condition.threshold)}`, isFailed: !condition.ok };
}

// Every measure the board got from Sonar. One it doesn't know keeps Sonar's own name, so a failure is never left out.
function measuresOf(gate) {
    const conditions = gate?.conditions ?? [];
    if (conditions.length === 0) return [];
    const known = MEASURES.map((measure) => measureRow(measure, conditions.find((item) => item.metric === measure.metric)));
    const others = conditions.filter((item) => !KNOWN.has(item.metric))
        .map((item) => measureRow({ metric: item.metric, label: item.metric, show: String, limit: "limit" }, item));
    return [...known, ...others];
}

const hasVerdict = (gate) => gate?.status === "passed" || gate?.status === "failed";

function checkedText(gate) {
    return hasVerdict(gate) && gate.checked_at ? `Checked ${dayClockText(gate.checked_at)}` : null;
}

export function gateColumns(rows) {
    return rows.map((row) => {
        const { label, tone, url } = gateView(row.gate);
        const measures = hasVerdict(row.gate) ? measuresOf(row.gate) : [];
        return { id: row.id, name: row.name, label, tone, checked: checkedText(row.gate), url, measures, main: mainLine(row.mainGate) };
    });
}

export function gateSummary(rows) {
    const checked = rows.filter((row) => hasVerdict(row.gate));
    if (checked.length === 0) return "Not checked yet";
    const passed = checked.filter((row) => row.gate.status === "passed").length;
    const missing = rows.length - checked.length;
    const text = `${passed} of ${checked.length} passed`;
    return missing > 0 ? `${text}, ${missing} not checked yet` : text;
}
