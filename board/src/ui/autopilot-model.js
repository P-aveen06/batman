import { plural } from "./format.js";

// Same rule as the API: a card is open until it is merged.
export function isOpenCard(card) {
    return !card.merged_at && !(card.column === "in_pr" && card.run_status === "done");
}

export function isAutopilotOff(card) {
    return isOpenCard(card) && !card.autopilot;
}

// The switch for a whole project is checked only when every open subtask is on.
export function autopilotChecked({ open, autopilot }) {
    return open > 0 && autopilot === open;
}

function subtasksPhrase(open) {
    return open === 1 ? "the 1 open subtask" : `all ${open} open subtasks`;
}

export function autopilotLine({ open, autopilot }) {
    if (open === 0) return "No open subtasks";
    if (autopilot === open) return `On for ${subtasksPhrase(open)}`;
    if (autopilot === 0) return `Off for ${subtasksPhrase(open)}`;
    return `On for ${autopilot} of ${open} open subtasks`;
}

export function changedText(on, changed) {
    if (changed === 0) return "No subtask needed a change.";
    return `Autopilot turned ${on ? "on" : "off"} for ${plural(changed, "subtask")}.`;
}
