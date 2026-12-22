import { useId } from "react";
import { formatDayClock, formatDuration, plural } from "../format.js";
import { formatTokens } from "../run-log-model.js";

const RESULT_LABELS = {
    completed: "Finished",
    interrupted: "Interrupted",
    failed: "Failed",
    timed_out: "Timed out",
};

const PURPOSE_LABELS = { write: "Write", fix: "Fix" };

const isNumber = (value) => typeof value === "number";

// "700 thousand in, 12 thousand out". A missing value is named as not recorded, never as 0.
function tokenText(tokens) {
    if (!tokens || (!isNumber(tokens.input) && !isNumber(tokens.output))) return "Not recorded";
    const input = isNumber(tokens.input) ? `${formatTokens(tokens.input)} in` : "in not recorded";
    const output = isNumber(tokens.output) ? `${formatTokens(tokens.output)} out` : "out not recorded";
    return `${input}, ${output}`;
}

function resultText(session) {
    if (RESULT_LABELS[session.result]) return RESULT_LABELS[session.result];
    return session.ended_at ? "Ended" : "Still running";
}

function sessionDuration(session) {
    if (!session.ended_at) return null;
    return formatDuration(Date.parse(session.ended_at) - Date.parse(session.started_at));
}

function SessionRow({ session }) {
    const duration = sessionDuration(session);
    const files = typeof session.files_changed === "number" ? plural(session.files_changed, "file changed", "files changed") : null;
    return (
        <li className="session-row">
            <div className="session-head">
                <strong>Try {session.attempt} · {PURPOSE_LABELS[session.purpose] ?? session.purpose}</strong>
                <span className="muted small">{session.model ?? "Model not recorded"}</span>
                <span className="muted small">{formatDayClock(session.started_at)}</span>
                <span className="small">{resultText(session)}</span>
            </div>
            <dl className="session-facts small">
                <div><dt>Time</dt><dd>{duration ?? "Not recorded"}</dd></div>
                <div><dt>Tokens</dt><dd>{tokenText(session.tokens)}</dd></div>
                {typeof session.estimated_usd === "number" && (
                    <div><dt>Estimate</dt><dd>${session.estimated_usd.toFixed(2)} (Tirion&apos;s own estimate)</dd></div>
                )}
                {files && <div><dt>Files</dt><dd>{files}</dd></div>}
            </dl>
            {session.summary ? <p className="small">{session.summary}</p> : null}
        </li>
    );
}

export function TaskSessions({ sessions }) {
    const id = useId();
    const ordered = [...(sessions ?? [])].sort((a, b) => b.started_at.localeCompare(a.started_at));
    return (
        <section className="card" aria-labelledby={`${id}-heading`}>
            <h2 id={`${id}-heading`} className="section-title">Tirion sessions</h2>
            {ordered.length ? (
                <ul className="session-list">
                    {ordered.map((session) => <SessionRow key={session.session_id} session={session} />)}
                </ul>
            ) : <p className="muted">No Tirion sessions for this subtask yet.</p>}
        </section>
    );
}
