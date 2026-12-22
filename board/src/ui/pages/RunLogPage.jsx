import { useState } from "react";
import { getProjects, getRunLog } from "../api.js";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { FilterButton } from "../components/FilterButton.jsx";
import { RunPeriod } from "../components/RunPeriod.jsx";
import { formatDate, formatDayClock } from "../format.js";
import { navigate } from "../router.js";
import { projectStanding, sortProjects } from "../project-standing.js";
import { realRunStart, toIso } from "../run-start.js";
import { usePoll } from "../use-poll.js";
import { RunFlow } from "../components/RunFlow.jsx";
import { RunTotals } from "../components/RunTotals.jsx";
import { ProjectTable } from "../components/ProjectTable.jsx";
import { GateCard } from "../components/GateCard.jsx";
import { TirionSessions } from "../components/TirionSessions.jsx";
import { SubtaskTable } from "../components/SubtaskTable.jsx";
import { ProjectName } from "../components/ProjectName.jsx";
import { RunLogDownload } from "../components/RunLogDownload.jsx";
import { buildFlow, emptyTiles, ownNeedsYou, projectRows, projectNames, totalsTiles } from "../run-log-model.js";
import "../styles/run-log.css";

function gateRows(projects, selected) {
    return projects
        .filter((p) => selected == null || p.id === selected)
        .map((p) => ({ id: p.id, name: p.name, integration: p.gates?.integration ?? null, main: p.gates?.main ?? null }));
}

// What the chosen period asks the API for, and its name in the downloaded file.
// Before the real run starts its period has nothing to ask for.
function periodOf(range, start) {
    const runStart = realRunStart();
    if (range === "real") {
        return { from: runStart, isWaiting: !runStart, name: runStart ? `Real run, from ${formatDate(runStart)}` : "Real run" };
    }
    if (range === "earlier") {
        return { to: runStart, name: runStart ? `Earlier tests, until ${formatDate(runStart)}` : "Earlier tests" };
    }
    return { from: start, name: start ? `From ${formatDate(start)}` : "Everything recorded" };
}

function emptyText({ from, isWaiting }) {
    if (isWaiting) return "Not started yet. The count starts with the real run. What ran before is under Earlier tests.";
    if (from) return `Nothing has run since ${formatDayClock(from)}.`;
    return "Nothing recorded yet. The Run log starts with the first subtask that runs.";
}

function EmptyLog({ period }) {
    return (
        <>
            <RunTotals tiles={emptyTiles()} />
            <p className="card run-empty">{emptyText(period)}</p>
        </>
    );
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

function LogContent({ log, period, projects, selected }) {
    if (period.isWaiting) return <EmptyLog period={period} />;
    if (!log.data) return log.isLoading ? <p className="muted">Loading…</p> : null;
    if (log.data.started_at == null) return <EmptyLog period={period} />;
    return <LogBody data={log.data} projects={projects} selected={selected} />;
}

async function loadLog(query) {
    const log = ownNeedsYou(await getRunLog(query));
    return { ...log, projects: sortProjects(log.projects) };
}

export default function RunLogPage({ params }) {
    const [start, setStart] = useState(toIso(params?.from));
    const [range, setRange] = useState(start ? "chosen" : "real");
    const [selected, setSelected] = useState(null);
    const period = periodOf(range, start);
    const log = usePoll(
        () => loadLog({ project: selected, from: period.from, to: period.to }),
        { intervalMs: 30000, deps: [selected, range, start], isPaused: Boolean(period.isWaiting) },
    );
    const chooseStart = (iso) => {
        setStart(iso);
        setRange(iso ? "chosen" : "real");
        navigate("runLog", { from: iso });
    };
    const projectsPoll = usePoll(getProjects, { intervalMs: 30000 });
    const projects = sortProjects(projectsPoll.data);
    const project = projects.find((p) => p.id === selected)?.name ?? "All projects";

    return (
        <div className="page run-log">
            <div className="run-header">
                <h1 className="run-title">Run log</h1>
                <RunLogDownload
                    data={log.data?.started_at ? log.data : null}
                    about={{ period: period.name, project, isOneProject: selected != null }}
                />
            </div>
            <div className="run-filters">
                <div role="group" aria-label="Project" className="run-filter-group">
                    <FilterButton on={selected == null} onClick={() => setSelected(null)}>All projects</FilterButton>
                    {projects.map((p) => (
                        <FilterButton key={p.id} on={selected === p.id} standing={projectStanding(p)} onClick={() => setSelected(p.id)}>
                            <ProjectName project={p} />
                        </FilterButton>
                    ))}
                </div>
                <RunPeriod range={range} start={start} onRange={setRange} onStart={chooseStart} />
            </div>
            <ErrorNote message={log.error} />
            <LogContent log={log} period={period} projects={projects} selected={selected} />
        </div>
    );
}
