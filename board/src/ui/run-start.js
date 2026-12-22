import { useSyncExternalStore } from "react";

// The time the numbers count from, kept in this browser. It only narrows what is shown; nothing recorded changes.
const START_STORAGE = "batman-run-start";
const CHANGED = "batman:run-start";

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

export function readRunStart() {
    try {
        return toIso(window.localStorage.getItem(START_STORAGE));
    } catch {
        return null;
    }
}

export function saveRunStart(value) {
    const iso = toIso(value);
    try {
        if (iso) window.localStorage.setItem(START_STORAGE, iso);
        else window.localStorage.removeItem(START_STORAGE);
    } catch {
        // Storage can be blocked; the address still holds the time for the Run log page.
    }
    window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange) {
    window.addEventListener(CHANGED, onChange);
    window.addEventListener("storage", onChange);
    return () => {
        window.removeEventListener(CHANGED, onChange);
        window.removeEventListener("storage", onChange);
    };
}

export function useRunStart() {
    return useSyncExternalStore(subscribe, readRunStart, () => null);
}
