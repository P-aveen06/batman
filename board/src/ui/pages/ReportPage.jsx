import { useRef } from "react";
import { getProjects, getRunLog, getTask } from "../api.js";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { FilterButton } from "../components/FilterButton.jsx";
import { BuiltCard } from "../components/report/BuiltCard.jsx";
import { GatesCard } from "../components/report/GatesCard.jsx";
import { NeedsYouCard } from "../components/report/NeedsYouCard.jsx";
import { OutcomeCard } from "../components/report/OutcomeCard.jsx";
import { ProjectsCard } from "../components/report/ProjectsCard.jsx";
import { ReportHero } from "../components/report/ReportHero.jsx";
import { TimesCard } from "../components/report/TimesCard.jsx";
import { TirionStrip } from "../components/report/TirionStrip.jsx";
import { TroubleCard } from "../components/report/TroubleCard.jsx";
import { formatClock, plural } from "../format.js";
import { greeting } from "../morning.js";
import {
    builtByProject, firstTryTile, mergedOverTime, needsYouIds, outcomeGroups, projectSummaries, sortNeedsYou,
    subtaskTimes, summaryOf, tirionStrip, tirionTile, troubles, windowText,
} from "../report-model.js";
import { navigate } from "../router.js";
import { realRunStart } from "../run-start.js";
import { statusView } from "../status-view.js";
import { useNow } from "../use-now.js";
import { usePoll } from "../use-poll.js";
import { useReportSeen } from "../use-report-seen.js";
import "../styles/report.css";

function dateLine(now) {
    const day = now.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    return `${day}, ${formatClock(now.toISOString())}`;
}

function PeriodChoice({ isTests }) {
    return (
        <div role="group" aria-label="Period" className="row">
            <FilterButton on={!isTests} onClick={() => navigate("report")}>Real run</FilterButton>
            <FilterButton on={isTests} onClick={() => navigate("report", { of: "tests" })}>Earlier tests</FilterButton>
        </div>
    );
}

function StatusPill({ status, projects, now }) {
    const view = statusView(status, now, projects);
    return view && <p className={`report-status status-eyebrow tone-${view.tone}`}>{view.eyebrow}</p>;
}

function ReportBody({ log, summary, projects, now, youRef }) {
    const ids = needsYouIds(log);
    const needsYou = usePoll(
        () => Promise.all(ids.map(getTask)),
        { intervalMs: 300000, deps: [ids], isPaused: ids.length === 0 },
    );
    const rows = projectSummaries(log, projects);
    const trouble = <TroubleCard items={troubles(log, rows)} />;
    const hasNeedsYou = ids.length > 0;
    return (
        <>
            <div className="report-grid">
                <div className="report-main">
                    <ReportHero summary={summary} chart={mergedOverTime(log)} now={now} />
                    <div className="report-three">
                        <OutcomeCard groups={outcomeGroups(log.tasks)} tirion={tirionTile(log)} firstTry={firstTryTile(log)} />
                        <ProjectsCard rows={rows} />
                        <TimesCard times={subtaskTimes(log)} />
                    </div>
                    {hasNeedsYou && trouble}
                </div>
                <div className="report-side">
                    <NeedsYouCard poll={needsYou} count={ids.length} details={sortNeedsYou(needsYou.data ?? [])} cardRef={youRef} />
                    {!hasNeedsYou && trouble}
                </div>
            </div>
            <GatesCard rows={rows} nowIso={now.toISOString()} />
            <TirionStrip strip={tirionStrip(log)} period={windowText(summary.window, now)} />
            <BuiltCard projects={builtByProject(log)} />
        </>
    );
}

function EmptyReport({ isWaiting, isTests }) {
    if (isWaiting) {
        return <p className="card report-empty">Not started yet. The report fills itself when the real run starts. What ran before is under Earlier tests.</p>;
    }
    return <p className="card report-empty">{isTests ? "No earlier test is recorded." : "Nothing has run since the real run started."}</p>;
}

function ReportContent({ log, isWaiting, isTests, summary, ...rest }) {
    if (summary) return <ReportBody log={log.data} summary={summary} {...rest} />;
    if (isWaiting || log.data) return <EmptyReport isWaiting={isWaiting} isTests={isTests} />;
    return log.isLoading ? <p className="muted">Loading…</p> : null;
}

export default function ReportPage({ params, status }) {
    const isTests = params?.of === "tests";
    const start = realRunStart();
    const isWaiting = !isTests && !start;
    const now = useNow();
    const youRef = useRef(null);
    const log = usePoll(
        () => getRunLog(isTests ? { to: start } : { from: start }),
        { intervalMs: 60000, deps: [isTests, start], isPaused: isWaiting },
    );
    const projects = usePoll(getProjects, { intervalMs: 60000 });
    const summary = log.data ? summaryOf(log.data) : null;
    useReportSeen(isTests ? null : summary?.window.end);

    return (
        <div className="page report">
            <header className="report-top">
                <div>
                    <p className="report-eyebrow">{dateLine(now)}</p>
                    <h1 className="page-title">{greeting(now)}</h1>
                </div>
                <div className="row">
                    <PeriodChoice isTests={isTests} />
                    <StatusPill status={status} projects={projects.data} now={now} />
                    {summary?.needsYou > 0 && (
                        <button type="button" className="btn-primary" onClick={() => youRef.current?.scrollIntoView({ block: "center" })}>
                            Review {plural(summary.needsYou, "subtask")}
                        </button>
                    )}
                </div>
            </header>
            <ErrorNote message={log.error ?? projects.error} />
            <ReportContent
                log={log}
                isWaiting={isWaiting}
                isTests={isTests}
                summary={summary}
                projects={projects.data}
                now={now}
                youRef={youRef}
            />
        </div>
    );
}
