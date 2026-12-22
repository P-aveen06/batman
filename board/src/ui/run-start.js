import { RUN_STARTED_AT } from "./run-config.js";

// Any date text as an ISO time, or null when it isn't a date.
export function toIso(value) {
    if (!value) return null;
    const time = new Date(value);
    return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

// An ISO time as the text a datetime-local input holds, in local time.
export function toInputValue(iso) {
    if (!iso) return "";
    const time = new Date(iso);
    const local = new Date(time.getTime() - time.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
}

// When the real run started, or null before it starts.
export const realRunStart = () => toIso(RUN_STARTED_AT);
