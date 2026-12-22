import { formatDate, formatDuration } from "./format.js";
import { buildFlow, projectNames, subtaskRows, totalsTiles } from "./run-log-model.js";

// Text from a card must not break the table it is in.
function cell(value) {
    return String(value ?? "").replaceAll("\\", String.raw`\\`).replaceAll("|", String.raw`\|`).replaceAll(/\s+/g, " ").trim();
}

function table(head, rows) {
    const line = (cells) => `| ${cells.map(cell).join(" | ")} |`;
    return [line(head), line(head.map(() => "---")), ...rows.map(line)];
}

function totalsLines(data, isOneProject) {
    return totalsTiles(data, isOneProject).map((tile) => {
        const more = tile.sub ? ` (${tile.sub})` : "";
        return `- ${tile.label}: ${tile.value}${more}`;
    });
}

function timelineLines(data) {
    const ends = new Map(data.timeline.map((entry) => [entry.started_at, entry.ended_at]));
    return buildFlow(data.timeline, data.projects, data.now).filter((item) => item.kind !== "now").flatMap((item) => {
        const end = formatDate(ends.get(item.time)) ?? "still going";
        const cards = item.tasks.map((task) => `    - ${task.title}, ${task.project}: ${task.outcome[0]}`);
        return [`- ${formatDate(item.time)} to ${end}: ${item.title}`, ...item.lines.map((line) => `    ${line}`), ...cards];
    });
}

function cardRows(data) {
    const oldestFirst = [...data.tasks].reverse();
    const rows = subtaskRows(oldestFirst, projectNames(data.projects), "order", data.now);
    return rows.map((row, index) => {
        const { started_at: started, ended_at: ended } = oldestFirst[index];
        return [row.title, row.project, formatDate(started) ?? row.started, formatDate(ended) ?? row.ended, row.played, row.tries, row.result[0]];
    });
}

// The Run log as a text a person can read: the totals, every stretch of work and every stop, and every card.
// `data` is what the page shows; `period` and `project` are the names of what was chosen there.
export function runLogText(data, { period, project, isOneProject = false }) {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const cards = cardRows(data);
    return [
        "# Batman run log",
        "",
        `- Period: ${period}`,
        `- Projects: ${project}`,
        `- Saved: ${formatDate(data.now)}`,
        `- Times are in ${zone}`,
        "",
        "## Totals",
        "",
        ...totalsLines(data, isOneProject),
        "",
        "## By project",
        "",
        ...table(["Project", "Played", "Merged"], data.projects.map((p) => [p.name, formatDuration(p.played_ms), p.merged])),
        "",
        "## What happened, with every stop",
        "",
        ...timelineLines(data),
        "",
        `## Cards (${cards.length})`,
        "",
        ...table(["Card", "Project", "Started", "Ended", "Played", "Attempt", "Result"], cards),
        "",
    ].join("\n");
}

export function runLogJson(data, { period, project }) {
    return `${JSON.stringify({ period, project, ...data }, null, 2)}\n`;
}

// "batman-run-log-2026-12-23-1035.md", in local time.
export function runLogFileName(iso, extension) {
    const time = new Date(iso);
    const two = (value) => String(value).padStart(2, "0");
    const day = [time.getFullYear(), two(time.getMonth() + 1), two(time.getDate())].join("-");
    return `batman-run-log-${day}-${two(time.getHours())}${two(time.getMinutes())}.${extension}`;
}

export function saveFile(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
