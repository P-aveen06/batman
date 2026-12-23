import { useRef } from "react";
import { getProjects, getRunLog, getTask } from "../api.js";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { BuiltCard } from "../components/report/BuiltCard.jsx";
import { GatesCard } from "../components/report/GatesCard.jsx";
import { NeedsYouCard } from "../components/report/NeedsYouCard.jsx";
import { OutcomeCard } from "../components/report/OutcomeCard.jsx";
import { PeriodChoice } from "../components/report/PeriodChoice.jsx";
import { ProjectsCard } from "../components/report/ProjectsCard.jsx";
import { ReportHero } from "../components/report/ReportHero.jsx";
import { TimesCard } from "../components/report/TimesCard.jsx";
import { TirionStrip } from "../components/report/TirionStrip.jsx";
import { TroubleCard } from "../components/report/TroubleCard.jsx";
import { plural } from "../format.js";
import { greeting } from "../morning.js";
import {
    asOfPeriod, builtByProject, firstTryTile, mergedOverTime, needsYouIds, outcomeGroups, projectSummaries, sortNeedsYou,
    subtaskTimes, summaryOf, tirionStrip, tirionTile, troubles,
} from "../report-model.js";
import { periodNotes, reportPeriod } from "../report-period.js";
import { dayClockText, rangeText } from "../report-time.js";
import { realRunStart } from "../run-start.js";
import { statusView } from "../status-view.js";
import { useNow } from "../use-now.js";
import { usePoll } from "../use-poll.js";
import { useReportSeen } from "../use-report-seen.js";
import "../styles/report.css";

function dateLine(now) {
    return `${now.toLocaleDateString("en-GB", { weekday: "short" })} ${dayClockText(now)}`;
}

function StatusPill({ status, projects, now }) {
    const view = statusView(status, now, projects);
    return view && <p className={`report-status status-eyebrow tone-${view.tone}`}>{view.eyebrow}</p>;
}

function ReportBody({ log, summary, projects, youRef }) {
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
                    <ReportHero summary={summary} chart={mergedOverTime(log)} />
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
            <GatesCard rows={rows} />
            <TirionStrip strip={tirionStrip(log)} period={rangeText(summary.window)} />
            <BuiltCard projects={builtByProject(log)} />
        </>
    );
}

function PeriodNote({ notes }) {
    return notes.length > 0 && <p className="card report-note">{notes.join(" ")}</p>;
}

function EmptyReport({ period }) {
    const text = period.isWaiting
        ? "Not started yet. The report fills itself when the real run starts. What ran before is under Earlier tests."
        : period.empty;
    return <p className="card report-empty">{text}</p>;
}

function ReportContent({ poll, log, period, start, summary, ...rest }) {
    if (summary) {
        return (
            <>
                <PeriodNote notes={periodNotes(period, summary, start)} />
                <ReportBody log={log} summary={summary} {...rest} />
            </>
        );
    }
    if (period.isWaiting || log) return <EmptyReport period={period} />;
    return poll.isLoading ? <p className="muted">Loading…</p> : null;
}

// Only the real run changes by the minute.
const pollEvery = (period) => (period.id === "real" ? 60000 : 300000);

export default function ReportPage({ params, status }) {
    const start = realRunStart();
    const now = useNow();
    const period = reportPeriod(params, now, start);
    const youRef = useRef(null);
    const poll = usePoll(
        () => getRunLog({ from: period.from, to: period.to }),
        { intervalMs: pollEvery(period), deps: [period.id, period.from, period.to], isPaused: Boolean(period.isWaiting) },
    );
    const projects = usePoll(getProjects, { intervalMs: 60000 });
    const log = poll.data && asOfPeriod(poll.data, period.isPast);
    const summary = log ? summaryOf(log, period.isPast) : null;
    useReportSeen(period.id === "real" ? summary?.window.end : null);

    return (
        <div className="page report">
            <header className="report-top">
                <div>
                    <p className="report-eyebrow">{dateLine(now)}</p>
                    <h1 className="page-title">{greeting(now)}</h1>
                </div>
                <div className="row">
                    <StatusPill status={status} projects={projects.data} now={now} />
                    {summary?.needsYou > 0 && (
                        <button type="button" className="btn-primary" onClick={() => youRef.current?.scrollIntoView({ block: "center" })}>
                            Review {plural(summary.needsYou, "subtask")}
                        </button>
                    )}
                </div>
            </header>
            <PeriodChoice period={period} now={now} />
            <ErrorNote message={poll.error ?? projects.error} />
            <ReportContent
                poll={poll}
                log={log}
                period={period}
                start={start}
                summary={summary}
                projects={projects.data}
                youRef={youRef}
            />
        </div>
    );
}
