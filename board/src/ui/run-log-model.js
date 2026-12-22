import { projectStanding } from "./project-standing.js";
import { formatClock, formatDayClock, formatDuration, plural } from "./format.js";

export const NOT_RECORDED = "Not recorded";
const RESUME_TEXT = "Continues from the last finished step; the unfinished step starts again.";
const PAUSE_REASONS = {
    usage_limit: "usage limit reached",
    network: "connection lost",
    service_down: "a service was down",
    offline: "harness went offline",
};
const OUTCOME_LABELS = {
    building: ["Building", "run"],
    merged: ["Merged", "ok"],
    needs_you: ["Needs you", "you"],
    queued: ["Queued", "wait"],
    on_hold: ["On hold", "wait"],
    todo: ["To do", "wait"],
};
const RESULT_LABELS = {
    completed: ["Completed", "ok"],
    interrupted: ["Interrupted", "wait"],
    failed: ["Failed", "you"],
    timed_out: ["Timed out", "you"],
};
const PURPOSE_LABELS = { write: "Write the code", fix: "Fix failed checks" };
const SESSION_PARTS = [
    ["completed", "completed"],
    ["interrupted", "interrupted"],
    ["failed", "failed"],
    ["timed_out", "timed out"],
    ["running", "running"],
];

export function durationOrNull(ms) {
    return ms == null ? NOT_RECORDED : formatDuration(ms);
}

export function spanMs(startIso, endIso, nowIso) {
    return Date.parse(endIso ?? nowIso) - Date.parse(startIso);
}

export function projectNames(projects) {
    return new Map(projects.map((p) => [p.id, p.name]));
}

function nameOf(names, id) {
    return names.get(id) ?? id;
}

function sumBy(list, pick) {
    return list.reduce((sum, item) => sum + pick(item), 0);
}

function safeUrl(url) {
    return url && /^https?:\/\//.test(url) ? url : null;
}

function withReason(text, reason) {
    return reason ? `${text}: ${reason}` : text;
}

function soFar(open) {
    return open ? " so far" : "";
}

/* ---------- Flow ---------- */

export function taskLines(tasks, names) {
    return tasks.map((t, i) => ({
        key: `${t.task_id}-${i}`,
        title: t.title,
        project: nameOf(names, t.project_id),
        outcome: OUTCOME_LABELS[t.outcome] ?? [t.outcome, "wait"],
    }));
}

function mergedBreakdown(merged, names) {
    const counts = new Map();
    for (const t of merged) {
        counts.set(t.project_id, (counts.get(t.project_id) ?? 0) + 1);
    }
    return [...counts].map(([id, n]) => `${n} ${nameOf(names, id)}`).join(", ");
}

function workLines(tasks, current, names) {
    const merged = tasks.filter((t) => t.outcome === "merged");
    const stopped = tasks.filter((t) => t.outcome === "needs_you").length;
    const lines = [];
    if (merged.length > 0) {
        lines.push(`${plural(merged.length, "subtask")} merged: ${mergedBreakdown(merged, names)}.`);
    }
    if (stopped > 0) {
        lines.push(`${stopped} stopped to ask you.`);
    }
    if (current) {
        lines.push(`Building now: ${current.title}, ${nameOf(names, current.project_id)}.`);
    }
    return lines;
}

function workItem(entry, index, names) {
    const open = entry.ended_at == null;
    const verb = index === 0 ? "Started" : "Continued";
    const played = entry.played_ms == null ? "" : `, and played for ${formatDuration(entry.played_ms)}`;
    const tasks = entry.tasks ?? [];
    return {
        key: `work-${entry.started_at}`,
        kind: "work",
        time: entry.started_at,
        title: `${verb}${played}${soFar(open)}`,
        lines: workLines(tasks, entry.current, names),
        tasks: taskLines(tasks, names),
    };
}

function pauseItem(entry, names, nowIso) {
    const open = entry.ended_at == null;
    const length = formatDuration(spanMs(entry.started_at, entry.ended_at, nowIso));
    const title = withReason(`Unplugged for ${length}${soFar(open)}`, PAUSE_REASONS[entry.code]);
    const lines = [];
    if (entry.during) {
        lines.push(`It stopped during "${entry.during.title}" (${nameOf(names, entry.during.project_id)}). Its finished steps were kept.`);
    }
    if (!open) {
        lines.push(RESUME_TEXT);
    }
    return { key: `pause-${entry.started_at}`, kind: "pause", time: entry.started_at, title, lines, tasks: [] };
}

/** Flow items, oldest first. A final "now" item is added while the last entry is still open. */
export function buildFlow(timeline, projects, nowIso) {
    const names = projectNames(projects);
    const items = [];
    let works = 0;
    for (const entry of timeline) {
        if (entry.kind === "pause") {
            items.push(pauseItem(entry, names, nowIso));
        } else {
            items.push(workItem(entry, works, names));
            works += 1;
        }
    }
    const last = timeline.at(-1);
    if (last && last.ended_at == null) {
        const title = last.kind === "work" ? "Now: running" : "Now: unplugged";
        items.push({ key: "now", kind: "now", time: nowIso, title, lines: [], tasks: [] });
    }
    return items;
}

/* ---------- Totals ---------- */

function longestSub(longest, nowIso) {
    const end = longest.ended_at ? formatDayClock(longest.ended_at, new Date(nowIso)) : "now";
    return `${formatDayClock(longest.started_at, new Date(nowIso))} to ${end}`;
}

const wholeMinutes = (value) => Math.floor((value ?? 0) / 60000);

// Time since the first thing in the log, and the part of it that was neither played nor unplugged.
// It is taken from the whole minutes shown on the page, so the three times add up to the total there.
export function timeSplit(data) {
    const { totals, timeline, now } = data;
    const startedAt = timeline?.[0]?.started_at ?? data.started_at;
    if (!startedAt) return { startedAt: null, totalMs: null, waitingMs: null };
    const totalMs = spanMs(startedAt, null, now);
    const waiting = wholeMinutes(totalMs) - wholeMinutes(totals.played_ms) - wholeMinutes(totals.unplugged_ms);
    return { startedAt, totalMs, waitingMs: Math.max(0, waiting) * 60000 };
}

// One project's view can't tell waiting from work on the other projects, so its label says both.
function waitingTile(waitingMs, oneProject) {
    return {
        id: "waiting",
        label: oneProject ? "Other time" : "Waiting",
        value: durationOrNull(waitingMs),
        sub: oneProject ? "other projects, or nothing to build" : "nothing to build, or between subtasks",
    };
}

export function totalsTiles(data, oneProject = false) {
    const { totals, now: nowIso } = data;
    const { stops, longest } = totals;
    const { startedAt, totalMs, waitingMs } = timeSplit(data);
    return [
        {
            id: "played",
            label: "Played",
            value: durationOrNull(totals.played_ms),
            sub: startedAt ? `of ${formatDuration(totalMs)} since it started, ${formatDayClock(startedAt, new Date(nowIso))}` : null,
        },
        {
            id: "unplugged",
            label: "Unplugged",
            value: durationOrNull(totals.unplugged_ms),
            sub: "by a stop, a limit or a lost connection",
        },
        waitingTile(waitingMs, oneProject),
        {
            id: "stops",
            label: "Plug and play count",
            value: `${stops} ${stops === 1 ? "time" : "times"}`,
            sub: stops > 0 ? "it stopped and continued" : null,
        },
        {
            id: "longest",
            label: "Longest run without a stop",
            value: longest ? formatDuration(longest.ms) : NOT_RECORDED,
            sub: longest ? longestSub(longest, nowIso) : null,
        },
        {
            id: "finished",
            label: "Finished",
            value: plural(totals.merged, "subtask"),
            sub: totals.needs_you > 0 ? `${totals.needs_you} need you` : null,
        },
    ];
}

// The totals while nothing has run yet: all zero.
export function emptyTiles() {
    const totals = { played_ms: 0, unplugged_ms: 0, stops: 0, longest: null, merged: 0, needs_you: 0 };
    return totalsTiles({ totals, timeline: [], started_at: null, now: null })
        .map((tile) => ({ ...tile, value: tile.value === NOT_RECORDED ? formatDuration(0) : tile.value }));
}

// The same log with only its own cards counted as needing you, not cards left over from another period.
export function ownNeedsYou(data) {
    const waiting = data.tasks.filter((task) => task.outcome === "needs_you").length;
    return { ...data, totals: { ...data.totals, needs_you: waiting } };
}

/* ---------- Projects and gates ---------- */

function averageLine(p) {
    const base = `${formatDuration(p.average_ms)} on average`;
    return p.first_try == null ? base : `${base}, ${p.first_try} passed first try`;
}

// "Checked at 15:11" on the same day as now, "Checked Mon 15:11" on another day.
function clockAt(verb, iso, nowIso) {
    const clock = formatClock(iso);
    if (!clock) {
        return null;
    }
    const day = formatDayClock(iso, new Date(nowIso));
    return day === clock ? `${verb} at ${clock}` : `${verb} ${day}`;
}

function projectLines(p, nowIso) {
    const lines = [];
    if (p.building) {
        lines.push("Building now");
    } else if (p.state === "paused") {
        lines.push(clockAt("Switched off", p.state_changed_at, nowIso) ?? "Switched off");
    }
    if (p.average_ms != null) {
        lines.push(averageLine(p));
    }
    return lines;
}

export function projectRows(projects, nowIso = new Date().toISOString()) {
    return projects.map((p) => ({
        id: p.id,
        name: p.name,
        isOff: projectStanding(p) === "off",
        played: durationOrNull(p.played_ms),
        merged: p.merged,
        lines: projectLines(p, nowIso),
    }));
}

function checkedLine(gate, nowIso) {
    if (!gate.checked_at) {
        return null;
    }
    const when = clockAt("Checked", gate.checked_at, nowIso);
    return gate.merges == null ? when : `${when}, after ${plural(gate.merges, "merge")}`;
}

const METRIC_LABELS = {
    new_coverage: "Coverage on new code",
    new_duplicated_lines_density: "Duplicated lines on new code",
    new_security_hotspots_reviewed: "Security hotspots reviewed",
    new_violations: "New issues",
};

function conditionLines(conditions = []) {
    return conditions.map((c, i) => ({
        key: `${i}-${c.metric}`,
        text: `${METRIC_LABELS[c.metric] ?? c.metric}: ${c.actual}, needs ${c.threshold}: ${c.ok ? "met" : "not met"}`,
    }));
}

export function gateView(gate, nowIso = new Date().toISOString()) {
    if (!gate || gate.status === "none") {
        return { label: "Not checked yet", tone: "wait", checked: null, conditions: [], url: null };
    }
    const failed = gate.status === "failed";
    return {
        label: failed ? "Failed" : "Passed",
        tone: failed ? "you" : "ok",
        checked: checkedLine(gate, nowIso),
        conditions: failed ? conditionLines(gate.conditions) : [],
        url: safeUrl(gate.url),
    };
}

export function mainLine(gate) {
    const known = gate?.status === "passed" || gate?.status === "failed";
    return `Main branch: ${known ? gate.status : "not checked yet"}`;
}

/* ---------- Tirion sessions ---------- */

export function sessionCounts(sessions) {
    const counts = { completed: 0, interrupted: 0, failed: 0, timed_out: 0, running: 0 };
    for (const s of sessions) {
        if (s.ended_at == null) {
            counts.running += 1;
        } else if (s.result && s.result in counts) {
            counts[s.result] += 1;
        }
    }
    return counts;
}

export function sessionCountLine(counts) {
    return SESSION_PARTS.filter(([key]) => counts[key] > 0)
        .map(([key, word]) => `${counts[key]} ${word}`)
        .join(", ");
}

export function tirionTime(sessions, playedMs) {
    const ended = sessions.filter((s) => s.ended_at != null);
    if (ended.length === 0) {
        return { ms: null, share: null };
    }
    const ms = sumBy(ended, (s) => spanMs(s.started_at, s.ended_at));
    const share = playedMs > 0 ? Math.round((ms / playedMs) * 100) : null;
    return { ms, share };
}

/** Tasks merged in the log whose non-interrupted sessions were exactly one. */
export function oneGoStats(sessions, tasks) {
    const merged = new Set(tasks.filter((t) => t.outcome === "merged").map((t) => t.task_id));
    const counts = new Map();
    for (const s of sessions) {
        if (s.result !== "interrupted" && merged.has(s.task_id)) {
            counts.set(s.task_id, (counts.get(s.task_id) ?? 0) + 1);
        }
    }
    if (counts.size === 0) {
        return null;
    }
    const done = [...counts.values()].filter((n) => n === 1).length;
    return { done, of: counts.size };
}

export function formatTokens(n) {
    if (n >= 1e6) {
        return `${(n / 1e6).toFixed(1)} million`;
    }
    if (n >= 1e3) {
        return `${Math.round(n / 1e3)} thousand`;
    }
    return String(n);
}

/** Input and output tokens (cached tokens are part of input; reasoning is counted inside output). */
export function tokenStats(sessions) {
    const withTokens = sessions.filter((s) => s.tokens);
    if (withTokens.length === 0) {
        return null;
    }
    const input = sumBy(withTokens, (s) => s.tokens.input);
    const cached = sumBy(withTokens, (s) => s.tokens.cached);
    const output = sumBy(withTokens, (s) => s.tokens.output);
    const withUsd = sessions.filter((s) => s.estimated_usd != null);
    return {
        total: formatTokens(input + output),
        cachedPct: input > 0 ? Math.round((cached / input) * 100) : null,
        usd: withUsd.length > 0 ? sumBy(withUsd, (s) => s.estimated_usd) : null,
    };
}

export function actionRows(sessions) {
    const withActions = sessions.filter((s) => s.actions);
    if (withActions.length === 0) {
        return null;
    }
    const rows = [
        { label: "Read and searched code", value: sumBy(withActions, (s) => s.actions.read) },
        { label: "Ran commands and tests", value: sumBy(withActions, (s) => s.actions.command) },
        { label: "Edited files", value: sumBy(withActions, (s) => s.actions.edit) },
    ];
    const max = Math.max(...rows.map((r) => r.value));
    return rows.map((r) => ({ ...r, pct: max > 0 ? Math.round((r.value / max) * 100) : 0 }));
}

function tryText(attempt) {
    return attempt > 1 ? `, try ${attempt}` : "";
}

function sessionResult(s) {
    if (s.result) {
        return RESULT_LABELS[s.result] ?? [s.result, "wait"];
    }
    return s.ended_at == null ? ["Running", "run"] : [NOT_RECORDED, "wait"];
}

function tokenDetails(tokens) {
    if (!tokens) {
        return null;
    }
    return [
        ["Input", tokens.input],
        ["Cached", tokens.cached],
        ["Output", tokens.output],
        ["Reasoning", tokens.reasoning],
    ];
}

export function sessionRow(s, names, nowIso = new Date().toISOString()) {
    const actions = s.actions ? s.actions.read + s.actions.command + s.actions.edit + s.actions.other : null;
    return {
        id: s.session_id,
        title: s.task_title,
        purpose: `${PURPOSE_LABELS[s.purpose] ?? s.purpose}${tryText(s.attempt)}`,
        project: nameOf(names, s.project_id),
        started: formatDayClock(s.started_at, new Date(nowIso)),
        length: formatDuration(spanMs(s.started_at, s.ended_at, nowIso)),
        actions: actions == null ? NOT_RECORDED : String(actions),
        files: s.files_changed == null ? NOT_RECORDED : String(s.files_changed),
        result: sessionResult(s),
        details: {
            summary: s.summary ?? NOT_RECORDED,
            model: s.model ?? NOT_RECORDED,
            tokens: tokenDetails(s.tokens),
            usd: s.estimated_usd == null ? null : `about $${s.estimated_usd.toFixed(2)}`,
        },
    };
}

/* ---------- Subtasks ---------- */

function endedText(t, nowIso) {
    if (t.ended_at) {
        return formatDayClock(t.ended_at, new Date(nowIso));
    }
    return t.outcome === "building" ? "Now" : NOT_RECORDED;
}

function unpluggedText(ms) {
    if (ms == null) {
        return NOT_RECORDED;
    }
    return ms > 0 ? formatDuration(ms) : "–";
}

export function subtaskRows(tasks, names, mode, nowIso = new Date().toISOString()) {
    const list = mode === "longest" ? [...tasks].sort((a, b) => (b.played_ms ?? 0) - (a.played_ms ?? 0)) : tasks;
    return list.map((t) => ({
        key: t.task_id,
        title: t.title,
        module: t.module_title ?? null,
        project: nameOf(names, t.project_id),
        started: t.started_at ? formatDayClock(t.started_at, new Date(nowIso)) : NOT_RECORDED,
        ended: endedText(t, nowIso),
        played: durationOrNull(t.played_ms),
        unplugged: unpluggedText(t.unplugged_ms),
        tries: String(t.attempt),
        result: OUTCOME_LABELS[t.outcome] ?? [t.outcome, "wait"],
    }));
}
