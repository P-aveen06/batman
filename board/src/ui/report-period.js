import { plural } from "./format.js";
import { dayClockText } from "./report-time.js";

// The periods of the morning report. A day runs from midnight to midnight where the reader is.
export const DAY_CHOICES = [7, 15];

const pad = (value) => String(value).padStart(2, "0");

// The local date as a date input holds it, such as "2026-12-23".
export const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const midnight = (date, moveDays = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + moveDays);

// Midnight at the start of a date text, or null when it isn't a real date.
function parseDay(text) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? "");
    if (!parts) return null;
    const date = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
    return dayKey(date) === text ? date : null;
}

export const moveDay = (day, count) => dayKey(midnight(parseDay(day), count));

// The period in the page address. Anything unknown is the real run.
export function reportParams(query) {
    if (query.get("of") === "tests") return { of: "tests" };
    const days = Number(query.get("days"));
    if (DAY_CHOICES.includes(days)) return { days };
    const day = query.get("day");
    return parseDay(day) ? { day } : {};
}

function dayPeriod(day, now) {
    const start = parseDay(day);
    const end = midnight(start, 1);
    return {
        id: "day", day, from: start.toISOString(), to: end.toISOString(), isPast: end <= now,
        empty: start > now ? "This day hasn't started yet." : "No run was recorded on this day.",
    };
}

// What the page asks the API for. `start` is when the real run started, or null before that.
export function reportPeriod(params, now, start) {
    if (params?.of === "tests") return { id: "tests", from: null, to: start, isPast: true, empty: "No earlier test is recorded." };
    if (params?.days) {
        return {
            id: `days-${params.days}`, from: midnight(now, 1 - params.days).toISOString(), to: null, isPast: false,
            empty: `No run was recorded in the last ${params.days} days.`,
        };
    }
    if (params?.day) return dayPeriod(params.day, now);
    return {
        id: "real", from: start, to: null, isPast: false, isWaiting: !start,
        empty: "Nothing has run since the real run started.",
    };
}

function testNote(period, window, start) {
    if (period.id === "tests") return null;
    if (!start) return "These are test runs. The real run hasn't started yet.";
    const realStart = Date.parse(start);
    if (window.start >= realStart) return null;
    const started = `The real run started on ${dayClockText(start)}.`;
    return window.end <= realStart ? `These are test runs. ${started}` : `This period also counts test runs. ${started}`;
}

// What the reader has to know about a period that isn't the real run.
// `untimed` counts cards that merged in the period without a recorded run, from before the board recorded runs.
export function periodNotes(period, { window, untimed }, start) {
    if (period.id === "real") return [];
    const notes = [testNote(period, window, start)];
    if (untimed > 0) notes.push(`${plural(untimed, "more subtask")} merged without a recorded run, so the report doesn't count ${untimed === 1 ? "it" : "them"}.`);
    if (period.id === "day") notes.push("The day runs from midnight to midnight, so work across midnight counts partly in each day.");
    if (period.isPast) notes.push("What needs you, the whole project count and the Sonar gates show how things are now.");
    return notes.filter(Boolean);
}
