import { COLUMN_TITLES } from "../columns.js";

const columnColors = {
    todo: "#e8eef7",
    build: "#e3edf9",
    validation: "#e1f0ed",
    in_pr: "#ede8f7",
    on_hold: "#f3ecdf",
};

export const columns = Object.entries(COLUMN_TITLES).map(([key, title]) => ({ key, title, color: columnColors[key] }));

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
