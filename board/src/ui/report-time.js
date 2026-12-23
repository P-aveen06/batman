// Dates and times of the morning report, in local time, always with AM or PM.
const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
const HOUR_ONLY = new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: true });
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

// Newer browsers put a narrow space before AM and PM. A normal one keeps the text the same everywhere.
const plainSpaces = (text) => text.replaceAll("\u202f", " ");

// "3:35 AM"
export const clockText = (at) => plainSpaces(CLOCK.format(new Date(at)));

// "3 AM" on the full hour, else "3:15 AM", for the axis of a chart.
export function tickText(at) {
    const date = new Date(at);
    return date.getMinutes() === 0 ? plainSpaces(HOUR_ONLY.format(date)) : clockText(at);
}

// "23 Dec, 3:35 AM"
export const dayClockText = (at) => `${DAY.format(new Date(at))}, ${clockText(at)}`;

// A time on an axis. Midnight shows the date that starts there.
export function axisText(at) {
    const date = new Date(at);
    return date.getHours() === 0 && date.getMinutes() === 0 ? DAY.format(date) : tickText(at);
}

// Whether a time range touches more than one calendar day. An end at midnight still belongs to the day before.
export const isManyDays = ({ start, end }) => new Date(start).toDateString() !== new Date(end - 1).toDateString();

// A time inside a range, with the date when the range has more than one day.
export const clockIn = (window, at) => (isManyDays(window) ? dayClockText(at) : clockText(at));

// "23 Dec, 3:35 AM to 10:14 AM". The end has its own date when it is on another day.
export function rangeText({ start, end, isOpen }) {
    const from = dayClockText(start);
    if (isOpen) return `${from} to now`;
    const isSameDay = new Date(start).toDateString() === new Date(end).toDateString();
    return `${from} to ${isSameDay ? clockText(end) : dayClockText(end)}`;
}
