import { getRunLog } from "../api.js";
import { formatDayClock, formatDuration, plural } from "../format.js";
import { href } from "../router.js";
import { timeSplit } from "../run-log-model.js";
import { realRunStart } from "../run-start.js";
import { statusView } from "../status-view.js";
import { usePoll } from "../use-poll.js";
import { ErrorNote } from "./ErrorNote.jsx";

function NotStarted({ start }) {
    const text = start ? `Counted from ${formatDayClock(start)}. Nothing has run since.` : "Not started yet.";
    return (
        <>
            <p className="status-count">0 times</p>
            <p className="status-text">{text}</p>
        </>
    );
}

function RunCount({ runLog, start }) {
    const { totals } = runLog;
    const played = formatDuration(totals.played_ms);
    const unplugged = formatDuration(totals.unplugged_ms);
    const waiting = formatDuration(timeSplit(runLog).waitingMs);
    return (
        <>
            <p className="status-count">{plural(totals.stops, "time", "times")}</p>
            {played && unplugged && (
                <p className="status-text">Played {played}, unplugged {unplugged}, waiting {waiting}.</p>
            )}
            <p className="status-text">Counted from {formatDayClock(start)}.</p>
        </>
    );
}

function PlugAndPlay({ runLog, start }) {
    if (start && !runLog) return null;
    return (
        <section className="status-block" aria-labelledby="plug-and-play-heading">
            <h2 id="plug-and-play-heading" className="status-label">Plug and play count</h2>
            {runLog?.started_at ? <RunCount runLog={runLog} start={start} /> : <NotStarted start={start} />}
            <a className="status-link" href={href("runLog")}>Run log</a>
        </section>
    );
}

function NextInLine({ status }) {
    const next = status?.next;
    const place = next?.module_title ? `${next.project_name}, ${next.module_title}` : next?.project_name;
    return (
        <section className="status-block" aria-labelledby="next-in-line-heading">
            <h2 id="next-in-line-heading" className="status-label">Next in line</h2>
            {next ? (
                <>
                    <p className="status-title">{place}: {next.title}</p>
                    <p className="status-text">{plural(status.waiting_todo, "subtask")} waiting in To Do</p>
                </>
            ) : (
                <p className="status-text">Nothing is in line.</p>
            )}
        </section>
    );
}

export function StatusBar({ status, projects, error, isLoading }) {
    const start = realRunStart();
    const runLog = usePoll(() => getRunLog({ from: start }), { intervalMs: 60000, deps: [start], isPaused: !start });
    const view = statusView(status, new Date(), projects);
    let body = null;
    if (view) {
        body = (
            <>
                <p className={`status-eyebrow tone-${view.tone}`}>{view.eyebrow}</p>
                <p className="status-headline">{view.title}</p>
                {view.body && <p className="status-text">{view.body}</p>}
                {view.aside && <p className="status-aside">{view.aside}</p>}
            </>
        );
    } else if (error) {
        body = <ErrorNote message={error} />;
    } else if (isLoading) {
        body = <p className="status-text">Loading…</p>;
    }
    return (
        <section className="status-bar crop-marks" aria-label="Harness status">
            <div className="status-main">{body}</div>
            <PlugAndPlay runLog={runLog.data} start={start} />
            <NextInLine status={status} />
        </section>
    );
}
