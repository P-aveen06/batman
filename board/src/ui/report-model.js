import { formatDuration, plural } from "./format.js";
import { isSeriesProject, orderedIds, toneOf } from "./report-projects.js";
import { axisText, clockIn, dayClockText } from "./report-time.js";
import { projectNames, sessionCounts, tokenStats } from "./run-log-model.js";

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const time = (iso) => Date.parse(iso);
const sumBy = (list, pick) => list.reduce((sum, item) => sum + pick(item), 0);

const STOP_REASONS = {
    usage_limit: "the usage limit was reached",
    network: "the connection was lost",
    service_down: "a service was down",
    offline: "the harness went offline",
};

export const stopReason = (code) => STOP_REASONS[code] ?? "no reason was recorded";

/* ---------- The time the report covers ---------- */

// From the first thing that happened to the last one, or to now while something is still going on.
// Time after the last work doesn't count, so the report stays the same when it is read days later.
export function reportWindow(log) {
    const first = log?.timeline?.[0];
    if (!first) return null;
    const start = time(first.started_at);
    const isOpen = log.timeline.some((entry) => entry.ended_at == null);
    const lastEnd = Math.max(...log.timeline.map((entry) => time(entry.ended_at ?? log.now)));
    return { start, end: Math.max(lastEnd, start + MINUTE), isOpen };
}

/* ---------- Subtasks ---------- */

// A card that was deleted from the board after it ran has no title any more.
const isRemoved = (task) => task.title == null;

export function outcomeOf(task) {
    if (isRemoved(task)) return "removed";
    if (task.outcome === "merged") return task.attempt > 1 ? "retried" : "first";
    if (task.outcome === "needs_you") return "needs_you";
    return "open";
}

const OUTCOMES = [
    ["first", "Merged on the first try"],
    ["retried", "Merged after more tries"],
    ["needs_you", "Need you"],
    ["open", "Not finished"],
    ["removed", "Removed from the board since"],
];

// Every subtask that ran, in exactly one group. The groups add up to the total.
export function outcomeGroups(tasks) {
    const counts = new Map();
    for (const task of tasks) {
        const id = outcomeOf(task);
        counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return OUTCOMES.map(([id, label]) => ({ id, label, count: counts.get(id) ?? 0 }))
        .filter((group) => group.count > 0 || group.id !== "removed");
}

const isMerged = (task) => !isRemoved(task) && task.outcome === "merged";
export const mergedTasks = (log) => log.tasks.filter(isMerged);
export const needsYouIds = (log) => log.tasks.filter((task) => outcomeOf(task) === "needs_you").map((task) => task.task_id);

// Cards show their state of today. In a period that is over, one that merged later wasn't finished yet,
// and nothing goes on past the end.
export function asOfPeriod(log, isPast) {
    if (!isPast) return log;
    const merged = new Set(mergeEvents(log).map((event) => event.task_id));
    const isLater = (task) => task.outcome === "building" || (task.outcome === "merged" && !merged.has(task.task_id));
    const isOver = (session) => session.ended_at != null && time(session.ended_at) <= time(log.now);
    return {
        ...log,
        timeline: log.timeline.map((entry) => (entry.ended_at == null ? { ...entry, ended_at: log.now, current: null } : entry)),
        tasks: log.tasks.map((task) => (isLater(task) ? { ...task, outcome: "later" } : task)),
        sessions: log.sessions.map((session) => (isOver(session) ? session : { ...session, ended_at: log.now })),
    };
}

/* ---------- The headline ---------- */

function headlineParts(merged, needsYou, stops, isPast) {
    const none = isPast ? "Nothing merged" : "Nothing merged yet";
    const parts = [{ text: merged > 0 ? `${plural(merged, "subtask")} merged` : none }];
    if (needsYou > 0) parts.push({ text: `${needsYou} ${needsYou === 1 ? "needs" : "need"} you`, hot: true });
    parts.push({ text: stops > 0 ? `it stopped ${plural(stops, "time")}` : "it never stopped" });
    return parts;
}

function currentWork(log) {
    return log.timeline.find((entry) => entry.kind === "work" && entry.ended_at == null)?.current ?? null;
}

const pauseMs = (entry, nowIso) => time(entry.ended_at ?? nowIso) - time(entry.started_at);

// All stops, the longest first. A stop that is still going on counts up to now.
export function stopsOf(log) {
    return log.timeline.filter((entry) => entry.kind === "pause")
        .map((entry) => ({ ...entry, ms: pauseMs(entry, log.now) }))
        .sort((a, b) => b.ms - a.ms);
}

function summaryLines(log, window) {
    const total = formatDuration(window.end - window.start);
    const lines = [`It worked for ${formatDuration(log.totals.played_ms)} of ${total}.`];
    const [longest] = stopsOf(log);
    if (longest) lines.push(`The longest stop took ${formatDuration(longest.ms)}: ${stopReason(longest.code)}.`);
    const current = currentWork(log);
    if (current?.title) lines.push(`It is building "${current.title}" now.`);
    return lines;
}

export function summaryOf(log, isPast = false) {
    const window = reportWindow(log);
    if (!window) return null;
    const merged = mergedTasks(log).length;
    const needsYou = needsYouIds(log).length;
    return {
        window,
        merged,
        needsYou,
        untimed: Math.max(0, log.totals.merged - merged),
        played: formatDuration(log.totals.played_ms),
        headline: headlineParts(merged, needsYou, stopsOf(log).length, isPast),
        lines: summaryLines(log, window),
    };
}

/* ---------- Merged over time ---------- */

const TICK_HOURS = [0.25, 0.5, 1, 2, 3, 6, 12, 24, 48, 72, 168];

// Whole clock times inside the window, at most seven of them. The last bit is left out: a label there would be cut off.
export function hourTicks(window) {
    const span = window.end - window.start;
    const hours = TICK_HOURS.find((size) => span / (size * HOUR) <= 7) ?? Math.ceil(span / (7 * HOUR));
    const step = hours * HOUR;
    const offset = new Date(window.start).getTimezoneOffset() * MINUTE;
    const first = Math.ceil((window.start - offset) / step) * step + offset;
    const ticks = [];
    for (let at = first; at <= window.end - span * 0.03; at += step) ticks.push({ at, label: axisText(at) });
    return ticks;
}

function mergeEvents(log) {
    const kept = new Set(mergedTasks(log).map((task) => task.task_id));
    const last = new Map();
    for (const entry of log.timeline) {
        for (const task of entry.tasks ?? []) {
            if (task.outcome === "merged" && kept.has(task.task_id)) last.set(task.task_id, { ...task, at: time(task.at) });
        }
    }
    return [...last.values()].sort((a, b) => a.at - b.at);
}

const MAX_SERIES = 3;

// The projects with their own area. The rest are added up as "Other projects".
function seriesOf(events, names) {
    const ids = orderedIds([...new Set(events.map((event) => event.project_id))]);
    const own = ids.length > MAX_SERIES ? ids.slice(0, MAX_SERIES - 1) : ids;
    const series = own.map((id) => ({ id, name: names.get(id) ?? id }));
    if (own.length < ids.length) series.push({ id: "other", name: "Other projects" });
    return series.map((item, index) => ({ ...item, tone: toneOf(item.id, index), isOther: item.id === "other" }));
}

const belongsTo = (series, own) => (event) => (series.isOther ? !own.has(event.project_id) : event.project_id === series.id);

export function mergedOverTime(log) {
    const window = reportWindow(log);
    const events = mergeEvents(log);
    const series = seriesOf(events, projectNames(log.projects));
    const own = new Set(series.map((item) => item.id));
    return {
        window,
        total: events.length,
        events,
        series: series.map((item) => ({ ...item, times: events.filter(belongsTo(item, own)).map((event) => event.at) })),
        stops: stopsOf(log).map((stop) => ({ start: time(stop.started_at), end: time(stop.started_at) + stop.ms })),
    };
}

export const countUntil = (times, at) => times.filter((value) => value <= at).length;

// What the chart says at one moment.
export function chartReading(chart, at) {
    const latest = chart.events.filter((event) => event.at <= at).at(-1);
    return {
        clock: clockIn(chart.window, at),
        total: countUntil(chart.events.map((event) => event.at), at),
        rows: chart.series.map((item) => ({ id: item.id, name: item.name, tone: item.tone, count: countUntil(item.times, at) })),
        latest: latest?.title ?? null,
        isStopped: chart.stops.some((stop) => stop.start <= at && at < stop.end),
    };
}

/* ---------- Projects ---------- */

export function projectSummaries(log, projects) {
    const byId = new Map((projects ?? []).map((project) => [project.id, project]));
    const merged = mergedTasks(log);
    const shown = log.projects.filter((row) => isSeriesProject(row.id) || row.played_ms > 0);
    const rows = shown.map((row) => {
        const project = byId.get(row.id);
        return {
            id: row.id,
            name: row.name,
            merged: merged.filter((task) => task.project_id === row.id).length,
            average: row.average_ms == null ? null : formatDuration(row.average_ms),
            done: project ? { merged: project.counts.merged, total: project.counts.tasks } : null,
            gate: project?.gates?.integration ?? null,
            mainGate: project?.gates?.main ?? null,
        };
    });
    const order = orderedIds(rows.map((row) => row.id));
    return rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/* ---------- Time per subtask ---------- */

const BINS = [[0, 5, "under 5"], [5, 10, "5 to 10"], [10, 15, "10 to 15"], [15, 20, "15 to 20"], [20, Infinity, "20 or more"]];

export function subtaskTimes(log) {
    const times = mergedTasks(log).map((task) => task.played_ms);
    if (times.length === 0) return null;
    return {
        average: formatDuration(sumBy(times, (ms) => ms) / times.length),
        longest: formatDuration(Math.max(...times)),
        bins: BINS.map(([from, to, label]) => ({
            label, count: times.filter((ms) => ms >= from * MINUTE && ms < to * MINUTE).length,
        })),
    };
}

/* ---------- Tirion ---------- */

export function tirionTile(log) {
    const tokens = tokenStats(log.sessions);
    return { count: log.sessions.length, tokens: tokens ? `${tokens.total} tokens` : "tokens not recorded" };
}

export function firstTryTile(log) {
    const merged = mergedTasks(log);
    if (merged.length === 0) return null;
    const first = merged.filter((task) => outcomeOf(task) === "first").length;
    return { value: `${Math.round((first / merged.length) * 100)}%`, sub: `${first} of ${merged.length} merged` };
}

const CELL_MINUTES = [15, 30, 60, 120, 240, 480, 1440];
const MAX_CELLS = 48;

function overlapMs(ranges, from, to) {
    return sumBy(ranges, (range) => Math.max(0, Math.min(range.end, to) - Math.max(range.start, from)));
}

// 0 for nothing, then 1 to 4 by the share of the cell that was busy.
function levelOf(ms, cellMs) {
    return ms <= 0 ? 0 : Math.min(4, Math.floor((ms / cellMs) * 4) + 1);
}

function stripRow({ id, name, ranges }, { window, starts, cellMs }) {
    const cells = starts.map((start) => {
        const ms = overlapMs(ranges, start, start + cellMs);
        const label = `${clockIn(window, start)}: ${ms > 0 ? formatDuration(ms) : "none"}`;
        return { start, level: levelOf(ms, cellMs), label };
    });
    return { id, name, cells, total: formatDuration(sumBy(ranges, (range) => range.end - range.start)) };
}

// How long Tirion wrote code in each quarter of an hour, or longer cells for a long run, for each project.
export function tirionStrip(log) {
    const window = reportWindow(log);
    const minutes = CELL_MINUTES.find((size) => (window.end - window.start) / (size * MINUTE) < MAX_CELLS) ?? CELL_MINUTES.at(-1);
    const cellMs = minutes * MINUTE;
    const starts = [];
    const offset = new Date(window.start).getTimezoneOffset() * MINUTE;
    for (let at = Math.floor((window.start - offset) / cellMs) * cellMs + offset; at < window.end; at += cellMs) starts.push(at);
    const names = projectNames(log.projects);
    const ids = orderedIds([...new Set(log.sessions.map((session) => session.project_id))]);
    const rangesOf = (id) => log.sessions.filter((session) => session.project_id === id)
        .map((session) => ({ start: time(session.started_at), end: time(session.ended_at ?? log.now) }));
    const stops = stopsOf(log).map((stop) => ({ start: time(stop.started_at), end: time(stop.started_at) + stop.ms }));
    const grid = { window, starts, cellMs };
    const ticks = hourTicks(window);
    const labelOf = (start) => ticks.find((tick) => tick.at >= start && tick.at < start + cellMs)?.label ?? null;
    return {
        cellText: minutes < 60 ? `${minutes} minutes` : formatDuration(cellMs),
        labels: starts.map(labelOf),
        rows: ids.map((id) => stripRow({ id, name: names.get(id) ?? id, ranges: rangesOf(id) }, grid)),
        stops: stops.length > 0 ? stripRow({ id: "stops", name: "Unplugged", ranges: stops }, grid) : null,
    };
}

/* ---------- What went wrong ---------- */

function stopItem(log) {
    const stops = stopsOf(log);
    if (stops.length === 0) return null;
    const total = formatDuration(sumBy(stops, (stop) => stop.ms));
    const lines = stops.slice(0, 3).map((stop) => {
        const during = stop.during?.title ? `, during "${stop.during.title}"` : "";
        return `${dayClockText(stop.started_at)}, ${formatDuration(stop.ms)}: ${stopReason(stop.code)}${during}.`;
    });
    const rest = stops.length - lines.length;
    if (rest > 0) lines.push(`${plural(rest, "shorter stop")} more.`);
    return { id: "stops", title: `It stopped ${plural(stops.length, "time")}, ${total} in total`, lines };
}

function retryItem(log) {
    const tasks = log.tasks.filter((task) => !isRemoved(task) && task.attempt > 1).sort((a, b) => b.attempt - a.attempt);
    if (tasks.length === 0) return null;
    const results = { merged: "merged", needs_you: "needs you", building: "building now", on_hold: "on hold" };
    const lines = tasks.slice(0, 4).map((task) => `${task.title}: ${results[task.outcome] ?? "not finished"}, try ${task.attempt}.`);
    if (tasks.length > lines.length) lines.push(`${tasks.length - lines.length} more in the Run log.`);
    return { id: "retries", title: `${plural(tasks.length, "subtask")} needed more than one try`, lines };
}

function sessionItem(log) {
    const counts = sessionCounts(log.sessions);
    const parts = [["interrupted", "interrupted"], ["failed", "failed"], ["timed_out", "timed out"]]
        .filter(([key]) => counts[key] > 0).map(([key, word]) => `${counts[key]} ${word}`);
    const fixes = log.sessions.filter((session) => session.purpose === "fix").length;
    const lines = [];
    if (fixes > 0) lines.push(`${plural(fixes, "session")} went into fixing failed checks.`);
    if (parts.length === 0 && lines.length === 0) return null;
    const title = parts.length > 0 ? `Tirion sessions that didn't finish: ${parts.join(", ")}` : "Some checks failed at first";
    return { id: "sessions", title, lines };
}

function gateItem(rows) {
    const failed = rows.filter((row) => row.gate?.status === "failed");
    if (failed.length === 0) return null;
    return { id: "gates", title: `The Sonar gate fails on ${failed.map((row) => row.name).join(", ")}`, lines: [] };
}

function removedItem(log) {
    const removed = log.tasks.filter(isRemoved).length;
    if (removed === 0) return null;
    return {
        id: "removed",
        title: `${plural(removed, "subtask")} ran and ${removed === 1 ? "was" : "were"} removed from the board later`,
        lines: ["They don't count as merged here, because their cards are gone."],
    };
}

export function troubles(log, projectRows) {
    return [stopItem(log), retryItem(log), sessionItem(log), gateItem(projectRows), removedItem(log)].filter(Boolean);
}

/* ---------- What was built ---------- */

// Merged subtasks by project, in the order they were merged.
export function builtByProject(log) {
    const names = projectNames(log.projects);
    const events = mergeEvents(log);
    const window = reportWindow(log);
    const modules = new Map(log.tasks.map((task) => [task.task_id, task.module_title]));
    return orderedIds([...new Set(events.map((event) => event.project_id))]).map((id) => ({
        id,
        name: names.get(id) ?? id,
        tasks: events.filter((event) => event.project_id === id).map((event) => ({
            id: event.task_id,
            title: event.title,
            module: modules.get(event.task_id) ?? null,
            clock: clockIn(window, event.at),
        })),
    }));
}

/* ---------- What needs you ---------- */

const waitingCount = (detail) => (detail.blocks?.subtasks ?? 0) + (detail.blocks?.modules?.length ?? 0);

// The ones that hold up the most other work come first.
export function sortNeedsYou(details) {
    return details.filter((detail) => detail.task.run_status === "needs_you").sort((a, b) => waitingCount(b) - waitingCount(a));
}
