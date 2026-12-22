import { isOpenCard } from "./autopilot-model.js";

export function toggleId(ids, id) {
    const next = new Set(ids);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
}

// Keeps the selected ids that are still open cards. Returns the same set when nothing was dropped.
export function liveSelection(ids, cards) {
    const open = new Set(cards.filter(isOpenCard).map(({ id }) => id));
    const kept = new Set([...ids].filter((id) => open.has(id)));
    return kept.size === ids.size ? ids : kept;
}

// Adds the open cards among those shown. Cards hidden by a filter are not added.
export function addVisible(ids, visible) {
    const next = new Set(ids);
    for (const card of visible) {
        if (isOpenCard(card)) next.add(card.id);
    }
    return next;
}
