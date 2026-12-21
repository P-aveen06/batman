import { COLUMN_TITLES } from "../columns.js";

const columnColors = {
    todo: "#64748b",
    build: "#2563eb",
    validation: "#16a34a",
    in_pr: "#7c3aed",
    on_hold: "#d97706",
};

const columnTags = {
    build: [
        { id: "tirion", label: "Tirion CLI", description: "Implements the plan and writes code changes" },
        { id: "omega", label: "Omega Agents", description: "Orchestrated by Omega durable agents" },
    ],
    validation: [
        { id: "sonar", label: "SonarQube", description: "Checks quality gate, issues, and security hotspots" },
        { id: "omega", label: "Omega Agents", description: "Orchestrated by Omega durable agents" },
    ],
};

export const columns = Object.entries(COLUMN_TITLES).map(([key, title]) => ({
    key,
    title,
    color: columnColors[key],
    tags: columnTags[key] ?? [],
}));

export function toBoardCards(taskColumns) {
    return columns.flatMap(({ key }) => (taskColumns[key] ?? [])
        .toSorted((a, b) => a.position - b.position)
        .map((task) => ({ ...task, status: key })));
}

export function placeCard(cards, card, index) {
    const rest = cards.filter(({ id }) => id !== card.id);
    const destination = rest.filter(({ status }) => status === card.status);
    destination.splice(index, 0, card);
    return [...rest.filter(({ status }) => status !== card.status), ...destination];
}

export function applySavedCard(cards, task) {
    // Keep list-only fields on mutation responses.
    const previous = cards.find(({ id }) => id === task.id);
    return placeCard(cards, { ...previous, ...task, status: task.column }, task.position - 1);
}

const runLabels = {
    idle: "Idle",
    queued: "Queued",
    running: "Running",
    paused: "Paused",
    needs_you: "Needs you",
    done: "Done",
};

const gateLabels = { ok: "Gate OK", failed: "Gate failed" };

export function badgeText(card) {
    return {
        run: runLabels[card.run_status],
        attempt: card.attempt > 0 ? `Attempt ${card.attempt} of ${card.retry_limit}` : null,
        gate: gateLabels[card.last_gate] ?? null,
        stalled: card.stalled ? "Stalled" : null,
    };
}

export function matchesFilter(card, filter, query) {
    if (filter === "needs_you" && card.run_status !== "needs_you") return false;
    if (filter === "autopilot" && !card.autopilot) return false;
    if (filter === "done" && card.run_status !== "done") return false;
    const term = query.trim().toLowerCase();
    if (!term) return true;
    const text = `${card.title ?? ""} ${card.description ?? ""} ${card.needs_you_reason ?? ""}`.toLowerCase();
    return text.includes(term);
}
