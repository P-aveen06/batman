import { useEffect, useState } from "react";
import { getProjects, getRunLog } from "../api.js";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { FilterButton } from "../components/FilterButton.jsx";
import { RunPeriod } from "../components/RunPeriod.jsx";
import { formatDayClock } from "../format.js";
import { navigate } from "../router.js";
import { saveRunStart, toIso, useRunStart } from "../run-start.js";
import { usePoll } from "../use-poll.js";
import { RunFlow } from "../components/RunFlow.jsx";
import { RunTotals } from "../components/RunTotals.jsx";
import { ProjectTable } from "../components/ProjectTable.jsx";
import { GateCard } from "../components/GateCard.jsx";
import { TirionSessions } from "../components/TirionSessions.jsx";
import { SubtaskTable } from "../components/SubtaskTable.jsx";
import { buildFlow, projectRows, projectNames, totalsTiles } from "../run-log-model.js";
import "../styles/run-log.css";

function startOfToday() {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    return midnight.toISOString();
}

function gateRows(projects, selected) {
    return projects
        .filter((p) => selected == null || p.id === selected)
        .map((p) => ({ id: p.id, name: p.name, integration: p.gates?.integration ?? null, main: p.gates?.main ?? null }));
}

// The time the page asks the API to count from; undefined means everything recorded.
function rangeFrom(range, start) {
    if (range === "today") return startOfToday();
    if (range === "chosen") return start ?? undefined;
    return undefined;
}

function EmptyLog({ since }) {
    const text = since
        ? `Nothing has run since ${formatDayClock(since)}.`
        : "Nothing recorded yet. The Run log starts with the first subtask that runs.";
    return <p className="card run-empty">{text}</p>;
}

function LogBody({ data, projects, selected }) {
    const names = projectNames(data.projects);
    const flow = buildFlow(data.timeline, data.projects, data.now);
    const tiles = totalsTiles(data, selected != null);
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

export default function RunLogPage({ params }) {
    const linked = toIso(params?.from);
    const saved = useRunStart();
    const start = linked ?? saved;
    const [project, setProject] = useState(null);
    const [range, setRange] = useState(start ? "chosen" : "since");
    const from = rangeFrom(range, start);
    const log = usePoll(
        () => getRunLog({ project: project ?? undefined, from }),
        { intervalMs: 30000, deps: [project, range, start] },
    );
    useEffect(() => {
        if (linked) saveRunStart(linked);
    }, [linked]);
    const chooseStart = (iso) => {
        saveRunStart(iso);
        if (!iso) setRange("since");
        navigate("runLog", { from: iso });
    };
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
                    <RunPeriod range={range} start={start} onRange={setRange} onStart={chooseStart} />
                </div>
            </div>
            <ErrorNote message={log.error} />
            {log.isLoading && !log.data && <p className="muted">Loading…</p>}
            {log.data && log.data.started_at == null && <EmptyLog since={from} />}
            {log.data && log.data.started_at != null && <LogBody data={log.data} projects={projects} selected={project} />}
        </div>
    );
}
