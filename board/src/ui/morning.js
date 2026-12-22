const HOUR = 3600000;
const DAY_STARTS_AT = 5;
const MIN_RUN_MS = 3 * HOUR;
const SEEN_KEY = "batman-report-seen";

// "2026-12-23" in local time, or null before 5 in the morning: the night isn't over yet.
export function morningOf(now) {
    if (now.getHours() < DAY_STARTS_AT) return null;
    const two = (value) => String(value).padStart(2, "0");
    return [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
}

export function greeting(now) {
    const hour = now.getHours();
    if (hour < DAY_STARTS_AT || hour >= 17) return "Good evening";
    return hour < 12 ? "Good morning" : "Good afternoon";
}

// What this browser has seen: the day of the last report, and the time that report went up to.
export function readSeen() {
    try {
        return JSON.parse(window.localStorage.getItem(SEEN_KEY)) ?? {};
    } catch {
        return {};
    }
}

export function markSeen(now, until) {
    const day = morningOf(now);
    if (!day) return;
    try {
        window.localStorage.setItem(SEEN_KEY, JSON.stringify({ day, until: until ?? readSeen().until ?? 0 }));
    } catch {
        // Storage can be blocked. The pop-up then comes back with the next visit.
    }
}

// Whether to look for a report: the first visit of the day, once the run has gone on for three hours.
export function isReportDue(now, runStart, seen) {
    const day = morningOf(now);
    if (!day || !runStart || seen.day === day) return false;
    return now.getTime() - Date.parse(runStart) >= MIN_RUN_MS;
}
