import { formatClock, formatDayClock, formatDuration, plural, waitText } from "./format.js";

const stageLabels = { build: "Build", validation: "Code Validation", in_pr: "In PR" };

const waitTitles = {
    usage_limit: "Waiting for the usage limit",
    network: "Connection lost",
    service_down: "A service was down",
};

const waitBodies = {
    usage_limit: "The AI limit was reached during a subtask. Finished steps are kept.",
    network: "Batman can't reach its services. Finished steps are kept, and the unfinished one starts again.",
    service_down: "Finished steps are kept, and the unfinished one starts again.",
};

function usageUsed(status) {
    const usage = status?.usage;
    return usage && typeof usage.limit === "number" && usage.used >= usage.limit;
}

function workingBody(working, now) {
    const place = working.module_title ? `${working.project_name}, ${working.module_title}` : working.project_name;
    const parts = [`${place}.`];
    const stage = stageLabels[working.column];
    const elapsed = working.stage_entered_at ? formatDuration(now - new Date(working.stage_entered_at).getTime()) : null;
    if (stage && elapsed) parts.push(`In ${stage} for ${elapsed}.`);
    else if (stage) parts.push(`In ${stage}.`);
    if (working.tirion) parts.push("Tirion is writing the code.");
    return parts.join(" ");
}

function workingView(status, now) {
    const { working } = status;
    return {
        tone: "working",
        eyebrow: "Working",
        title: working.title,
        body: workingBody(working, now),
        aside: null,
    };
}

function waitingView(harness) {
    const code = harness.code;
    const time = formatClock(harness.resume_at);
    return {
        tone: "waiting",
        eyebrow: waitTitles[code] ?? "Waiting",
        title: time ? `Tries again at ${time}` : (waitText(code) ?? "Waiting for the harness"),
        body: waitBodies[code] ?? "Finished steps are kept.",
        aside: "No action needed",
    };
}

function offlineView(harness) {
    const since = formatClock(harness.since);
    return {
        tone: "offline",
        eyebrow: "Offline",
        title: since ? `No sign of the harness since ${since}` : "No sign of the harness",
        body: "Finished steps are kept. It continues from the last one when it's back.",
        aside: "Check that the machine running it is on",
    };
}

function limitView() {
    return {
        tone: "waiting",
        eyebrow: "Runs used up",
        title: "Daily run limit reached",
        body: "New subtasks start again after midnight IST.",
        aside: null,
    };
}

function nextIdleView(status) {
    if (status.next) {
        return {
            tone: "idle",
            eyebrow: "Idle",
            title: "Ready, next subtask starts shortly",
            body: `${status.next.title}, on ${status.next.project_name}.`,
            aside: null,
        };
    }
    return {
        tone: "idle",
        eyebrow: "Idle",
        title: "Nothing is running",
        body: `${plural(status.waiting_todo, "subtask")} waiting in To Do.`,
        aside: null,
    };
}

function allSwitchedOff(projects) {
    return Array.isArray(projects) && projects.length > 0 && projects.every((project) => project.state !== "running");
}

function switchedOffView() {
    return {
        tone: "idle",
        eyebrow: "Switched off",
        title: "Every project is off",
        body: "Nothing starts until you switch a project on.",
        aside: null,
    };
}

function idleView(status, projects, now) {
    if (allSwitchedOff(projects)) return switchedOffView();
    if (status.waiting_todo > 0 || status.next) return nextIdleView(status);
    return {
        tone: "idle",
        eyebrow: "All caught up",
        title: "Nothing left to do",
        body: "Add a module or send one through the API, and it starts on its own.",
        aside: status.last_merged_at ? `Last merged at ${formatDayClock(status.last_merged_at, now)}` : null,
    };
}

// What the dark status bar says. Returns null when there is no status yet.
// `projects` is optional; when every project is switched off, idle says so.
export function statusView(status, now = new Date(), projects = null) {
    if (!status) return null;
    const harness = status.harness ?? { state: "unknown" };
    if (harness.state === "unknown") {
        return { tone: "idle", eyebrow: "Not connected", title: "The harness hasn't connected yet", body: null, aside: null };
    }
    if (harness.state === "offline") return offlineView(harness);
    if (harness.state === "waiting") return waitingView(harness);
    if (status.working) return workingView(status, now);
    if (usageUsed(status)) return limitView();
    return idleView(status, projects, now);
}
