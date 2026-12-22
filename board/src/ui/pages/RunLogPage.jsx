import { useState } from "react";
import { getProjects, getRunLog } from "../api.js";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { usePoll } from "../use-poll.js";
import { RunFlow } from "../components/RunFlow.jsx";
import { RunTotals } from "../components/RunTotals.jsx";
import { ProjectTable } from "../components/ProjectTable.jsx";
import { GateCard } from "../components/GateCard.jsx";
import { TirionSessions } from "../components/TirionSessions.jsx";
import { SubtaskTable } from "../components/SubtaskTable.jsx";
import { buildFlow, projectRows, projectNames, totalsTiles } from "../run-log-model.js";
import "../styles/run-log.css";

const RANGES = [
    { id: "since", label: "Since the start" },
    { id: "today", label: "Today" },
];

function startOfToday() {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    return midnight.toISOString();
}

function filterClass(on) {
    return on ? "run-filter is-on" : "run-filter";
}

function FilterButton({ on, onClick, children }) {
    return (
        <button type="button" className={filterClass(on)} aria-pressed={on} onClick={onClick}>
            {children}
        </button>
    );
}

function gateRows(projects, selected) {
    return projects
        .filter((p) => selected == null || p.id === selected)
        .map((p) => ({ id: p.id, name: p.name, integration: p.gates?.integration ?? null, main: p.gates?.main ?? null }));
}

function EmptyLog() {
    return <p className="card run-empty">Nothing recorded yet. The Run log starts with the first subtask that runs.</p>;
}

function LogBody({ data, projects, selected }) {
    const names = projectNames(data.projects);
    const flow = buildFlow(data.timeline, data.projects, data.now);
    const tiles = totalsTiles(data.totals, data.started_at, data.now);
    return (
        <>
            <RunTotals tiles={tiles} />
            <div className="run-columns">
                <RunFlow items={flow} nowIso={data.now} />
                <div className="run-side">
                    <ProjectTable rows={projectRows(data.projects)} />
                    <GateCard rows={gateRows(projects, selected)} />
                </div>
            </div>
            <TirionSessions sessions={data.sessions} tasks={data.tasks} playedMs={data.totals.played_ms} names={names} nowIso={data.now} />
            <SubtaskTable tasks={data.tasks} names={names} />
        </>
    );
}

export default function RunLogPage() {
    const [project, setProject] = useState(null);
    const [range, setRange] = useState("since");
    const log = usePoll(
        () => getRunLog({ project: project ?? undefined, from: range === "today" ? startOfToday() : undefined }),
        { intervalMs: 30000, deps: [project, range] },
    );
    const projectsPoll = usePoll(getProjects, { intervalMs: 30000 });
    const projects = projectsPoll.data ?? [];

    return (
        <div className="page run-log">
            <div className="run-header">
                <h1 className="run-title">Run log</h1>
                <div className="run-filters">
                    <div role="group" aria-label="Project" className="run-filter-group">
                        <FilterButton on={project == null} onClick={() => setProject(null)}>All projects</FilterButton>
                        {projects.map((p) => (
                            <FilterButton key={p.id} on={project === p.id} onClick={() => setProject(p.id)}>{p.name}</FilterButton>
                        ))}
                    </div>
                    <div role="group" aria-label="Period" className="run-filter-group">
                        {RANGES.map((r) => (
                            <FilterButton key={r.id} on={range === r.id} onClick={() => setRange(r.id)}>{r.label}</FilterButton>
                        ))}
                    </div>
                </div>
            </div>
            <ErrorNote message={log.error} />
            {log.isLoading && !log.data && <p className="muted">Loading…</p>}
            {log.data && log.data.started_at == null && <EmptyLog />}
            {log.data && log.data.started_at != null && <LogBody data={log.data} projects={projects} selected={project} />}
        </div>
    );
}
