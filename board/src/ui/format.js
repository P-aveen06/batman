const MINUTE = 60000;
const HOUR = 60 * MINUTE;

export function formatDuration(ms) {
    if (typeof ms !== "number" || Number.isNaN(ms)) return null;
    if (ms <= 0) return "0 min";
    if (ms < MINUTE) return "under a minute";
    const totalMinutes = Math.floor(ms / MINUTE);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0) return `${minutes} min`;
    if (minutes === 0) return `${hours} h`;
    return `${hours} h ${minutes} min`;
}

export function formatClock(iso) {
    if (!iso) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function formatDayClock(iso, now = new Date()) {
    const clock = formatClock(iso);
    if (!clock) return null;
    const date = new Date(iso);
    if (sameDay(date, now)) return clock;
    const weekday = date.toLocaleDateString("en-GB", { weekday: "short" });
    return `${weekday} ${clock}`;
}

const DATE_AND_TIME = {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
};

// The full date and time, for a file that is read on another day.
export function formatDate(iso) {
    return iso ? new Date(iso).toLocaleString("en-GB", DATE_AND_TIME) : null;
}

export function formatAgo(iso, now = new Date()) {
    if (!iso) return null;
    const elapsed = now.getTime() - new Date(iso).getTime();
    if (Number.isNaN(elapsed)) return null;
    if (elapsed < HOUR) {
        const minutes = Math.floor(elapsed / MINUTE);
        return minutes === 0 ? "under a minute ago" : `${minutes} min ago`;
    }
    return `${formatDuration(elapsed)} ago`;
}

export function plural(count, singular, pluralForm = `${singular}s`) {
    return `${count} ${count === 1 ? singular : pluralForm}`;
}

const isUnmerged = (task) => !task.merged_at;

const doneLabels = { build: "Build finished", validation: "Checks passed", in_pr: "In PR" };

// The stage label for a subtask that is in a column. Null when the column has no stage label.
function stageLabel(task) {
    if (task.run_status === "done") return doneLabels[task.column] ?? null;
    const running = task.run_status === "running";
    if (task.column === "build") return running ? "Building" : "Queued";
    if (task.column === "validation") return running ? "Being checked" : "Queued for checks";
    if (task.column === "in_pr") return running ? "Merging" : "Queued to merge";
    return null;
}

// Subtask label shown in module lists. `next` is status.next's task_id (or null).
export function statusLabel(task, module = null, next = null) {
    if (task.run_status === "needs_you") return "Needs you";
    if (task.merged_at) return "Merged";
    const stage = stageLabel(task);
    if (stage) return stage;
    if (task.column === "on_hold") return "On hold";
    if (next && task.id === next) return "Next up";
    const earlier = module?.tasks?.find(
        (other) => other.id !== task.id && isUnmerged(other)
            && (other.module_position ?? Infinity) < (task.module_position ?? -Infinity),
    );
    if (earlier) return `Waiting for subtask ${earlier.module_position}`;
    return "To Do";
}

const waitLabels = {
    usage_limit: "usage limit reached",
    network: "connection lost",
    service_down: "a service was down",
    offline: "harness went offline",
};

export function waitText(code) {
    return waitLabels[code] ?? null;
}
