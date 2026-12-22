import { useId, useState } from "react";
import { postComment } from "../api.js";
import { COLUMN_TITLES } from "../../columns.js";
import { formatDayClock, formatDuration, plural, waitText } from "../format.js";
import { ErrorNote } from "./ErrorNote.jsx";

// Played = the work spans, from recorded spans only. Gaps between steps are queue time, not counted here.
export function spanSummary(spans, now = Date.now()) {
    if (!Array.isArray(spans) || spans.length === 0) return null;
    let played = 0;
    for (const span of spans) {
        const end = span.ended_at ? Date.parse(span.ended_at) : now;
        played += Math.max(0, end - Date.parse(span.started_at));
    }
    return { played: formatDuration(played) };
}

function countText(value, singular, pluralForm = `${singular}s`) {
    return typeof value === "number" ? plural(value, singular, pluralForm) : null;
}

const JOB_STEPS = { build: "build", validation: "checks", ship: "merge" };
const DONE_TITLES = { build: "Build finished", validation: "Checks passed" };
const STOPPED_TEXT = "It stopped and asked you.";

// Remarks are stored as text by the API.
function remarksText(details) {
    return typeof details.remarks === "string" ? details.remarks.trim() : "";
}

function tryText(details) {
    return typeof details.attempt === "number" ? `Try ${details.attempt}` : "A try";
}

function doneText(event, details) {
    if (details.job === "ship" && event.kind === "pr_opened") return { title: "Merged into the integration branch" };
    return { title: DONE_TITLES[details.job] ?? event.summary };
}

function endWithStop(text) {
    return /[.!?]$/.test(text) ? text : `${text}.`;
}

// The remarks, and after them "It stopped and asked you." when the try was put on hold.
function redDetail(event, details) {
    const remarks = remarksText(details);
    const stopped = event.kind === "hold" || details.to === "on_hold";
    if (!stopped) return remarks || null;
    return remarks ? `${endWithStop(remarks)} ${STOPPED_TEXT}` : STOPPED_TEXT;
}

function redText(event, details) {
    const attempt = tryText(details);
    const title = details.gate === "failed"
        ? `${attempt} didn't pass the Sonar gate`
        : `${attempt} didn't pass the checks`;
    return { title, detail: redDetail(event, details) };
}

function failedText(event, details) {
    const step = JOB_STEPS[details.job] ?? details.job;
    const detail = details.blocker?.detail ?? remarksText(details);
    return { title: `The ${step} step stopped`, detail: detail || null };
}

function jobWaitText(details) {
    const text = waitText(details.wait?.code);
    return { title: text ? `Waiting: ${text}` : "Waiting" };
}

const JOB_OUTCOMES = {
    done: doneText,
    red: redText,
    failed: failedText,
    paused: () => ({ title: "Paused" }),
    waiting: (event, details) => jobWaitText(details),
};

// A job result: its text comes from the job and outcome, whatever the event kind.
function jobResultText(event, details) {
    const make = JOB_OUTCOMES[details.outcome];
    return make ? make(event, details) : { title: event.summary ?? "Event" };
}

// The text for one event. Known kinds get a plain sentence; others keep the event's own summary.
export function eventText(event) {
    const details = event.details ?? {};
    if (details.job && details.outcome) return jobResultText(event, details);
    const known = {
        created: () => ({ title: "Subtask created" }),
        moved: () => (event.actor === "harness" || !COLUMN_TITLES[details.to]
            ? { title: event.summary }
            : { title: `Moved to ${COLUMN_TITLES[details.to]}` }),
        picked_up: () => ({ title: "Batman picked it up" }),
        acceptance_checks: () => ({ title: countText(details.count, "acceptance check") ? `Saved ${countText(details.count, "acceptance check")}` : "Saved acceptance checks" }),
        hold: () => ({ title: "Put on hold" }),
        resume: () => ({ title: "Resumed" }),
        retry: () => ({ title: event.actor === "harness" ? event.summary : "Another try was asked for" }),
        waiting: () => ({ title: waitText(details.code) ? `Waiting: ${waitText(details.code)}` : "Waiting" }),
        pr_opened: () => ({ title: "Pull request opened" }),
        pr_ready: () => ({ title: "Pull request ready" }),
        comment: () => ({ title: "Comment", detail: event.summary }),
        claim: () => ({ title: event.summary }),
        step_failed: () => ({ title: event.summary }),
        tirion_run: () => tirionText(event, details),
        limit_hit: () => ({ title: event.summary }),
        autopilot: () => ({ title: event.summary ?? "Event" }),
    };
    const make = known[event.kind];
    return make ? make() : { title: event.summary ?? "Event" };
}

function tirionText(event, details) {
    return { title: event.summary, detail: countText(details.files_changed, "file changed", "files changed") };
}

function Events({ events }) {
    if (!events) return <p className="muted">Loading…</p>;
    if (!events.length) return <p className="muted">Nothing has happened yet.</p>;
    const newestFirst = [...events].sort((a, b) => b.at.localeCompare(a.at));
    return (
        <ol className="event-list">
            {newestFirst.map((event) => {
                const text = eventText(event);
                return (
                    <li key={event.id} className="event-row">
                        <time className="event-time" dateTime={event.at}>{formatDayClock(event.at)}</time>
                        <div>
                            <p className="event-title">{text.title}</p>
                            {text.detail ? <p className="event-detail muted small">{text.detail}</p> : null}
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}

function CommentBox({ taskId, onPosted }) {
    const id = useId();
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    async function submit(event) {
        event.preventDefault();
        const value = text.trim();
        if (!value) return;
        setBusy(true);
        setError(null);
        try {
            await postComment(taskId, value);
            setText("");
            onPosted();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <form className="comment-form" onSubmit={submit}>
            <div className="field">
                <label htmlFor={`${id}-comment`}>Comment</label>
                <textarea
                    id={`${id}-comment`}
                    rows={2}
                    value={text}
                    disabled={busy}
                    placeholder="Add a note or instruction…"
                    onChange={(event) => setText(event.target.value)}
                />
            </div>
            <div className="row">
                <button type="submit" className="btn-secondary" disabled={busy || !text.trim()}>Post comment</button>
            </div>
            <ErrorNote message={error} />
        </form>
    );
}

export function TaskTimeline({ taskId, spans, events, onPosted }) {
    const id = useId();
    const summary = spanSummary(spans);
    return (
        <section className="card" aria-labelledby={`${id}-heading`}>
            <h2 id={`${id}-heading`} className="section-title">What Batman did</h2>
            {summary?.played ? <p className="muted">Played for {summary.played}.</p> : null}
            <Events events={events} />
            <CommentBox taskId={taskId} onPosted={onPosted} />
        </section>
    );
}
