import { useState } from "react";
import { Chip } from "./Chip.jsx";
import {
    NOT_RECORDED,
    actionRows,
    durationOrNull,
    oneGoStats,
    sessionCountLine,
    sessionCounts,
    sessionRow,
    tirionTime,
    tokenStats,
} from "../run-log-model.js";

const SHOWN = 5;

function Tile({ label, value, sub, className = "run-tile" }) {
    return (
        <div className={className}>
            <span className="run-tile-label">{label}</span>
            <span className="run-tile-value">{value}</span>
            {sub && <span className="run-tile-sub">{sub}</span>}
        </div>
    );
}

function SessionDetails({ details }) {
    return (
        <div className="run-session-details">
            <p className="small"><strong>Summary:</strong> {details.summary}</p>
            <p className="small"><strong>Model:</strong> {details.model}</p>
            {details.tokens ? (
                <dl className="run-token-list">
                    {details.tokens.map(([label, n]) => (
                        <div key={label}><dt>{label}</dt><dd>{n ?? NOT_RECORDED}</dd></div>
                    ))}
                </dl>
            ) : (
                <p className="small"><strong>Tokens:</strong> {NOT_RECORDED}</p>
            )}
            {details.usd && <p className="small">Estimated {details.usd}</p>}
        </div>
    );
}

function SessionRow({ row }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <tr>
                <th scope="row">
                    <span className="run-session-title">{row.title}</span>
                    <span className="muted small">{row.purpose}</span>
                    <button type="button" className="btn-link" aria-expanded={open} onClick={() => setOpen(!open)}>
                        {open ? "Hide details" : "Details"}
                    </button>
                </th>
                <td>{row.project}</td>
                <td className="num">{row.started}</td>
                <td className="num">{row.length}</td>
                <td className="num">{row.actions}</td>
                <td className="num">{row.files}</td>
                <td className="num"><Chip kind={row.result[1]}>{row.result[0]}</Chip></td>
            </tr>
            {open && (
                <tr>
                    <td colSpan={7}><SessionDetails details={row.details} /></td>
                </tr>
            )}
        </>
    );
}

function SessionTable({ rows }) {
    const [all, setAll] = useState(false);
    const shown = all ? rows : rows.slice(0, SHOWN);
    return (
        <>
            <div className="table">
                <table>
                    <thead>
                        <tr>
                            <th scope="col">Session</th>
                            <th scope="col">Project</th>
                            <th scope="col" className="num">Started</th>
                            <th scope="col" className="num">Length</th>
                            <th scope="col" className="num">Actions</th>
                            <th scope="col" className="num">Files changed</th>
                            <th scope="col" className="num">Result</th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((row) => <SessionRow key={row.id} row={row} />)}
                    </tbody>
                </table>
            </div>
            {rows.length > SHOWN && (
                <button type="button" className="btn-secondary run-show-all" aria-expanded={all} onClick={() => setAll(!all)}>
                    {all ? "Show fewer sessions" : `Show all ${rows.length} sessions`}
                </button>
            )}
        </>
    );
}

function ActionBars({ rows }) {
    if (!rows) {
        return <p className="muted small">{NOT_RECORDED}</p>;
    }
    return (
        <ul className="run-bars">
            {rows.map((r) => (
                <li key={r.label} className="run-bar-row">
                    <div className="run-bar-head"><span>{r.label}</span><span>{r.value}</span></div>
                    <div className="run-bar" aria-hidden="true"><span style={{ width: `${r.pct}%` }} /></div>
                </li>
            ))}
        </ul>
    );
}

function tokenSub(stats) {
    const parts = [];
    if (stats.cachedPct != null) parts.push(`${stats.cachedPct}% reused from cache`);
    if (stats.usd != null) parts.push(`worth about $${stats.usd.toFixed(2)}`);
    return parts.length ? parts.join(", ") : null;
}

export function TirionSessions({ sessions, tasks, playedMs, names, nowIso }) {
    const counts = sessionCounts(sessions);
    const time = tirionTime(sessions, playedMs);
    const oneGo = oneGoStats(sessions, tasks);
    const tokens = tokenStats(sessions);
    const rows = sessions.map((s) => sessionRow(s, names, nowIso));
    return (
        <section aria-labelledby="run-tirion-title" className="card run-tirion">
            <h2 id="run-tirion-title" className="run-section-title">Tirion sessions</h2>
            <p className="muted small">Each time Batman starts the Tirion CLI to write or fix code</p>
            <div className="run-tirion-body">
                <div className="run-tirion-main">
                    <div className="run-tirion-tiles">
                        <Tile label="Sessions" value={String(sessions.length)} sub={sessionCountLine(counts) || null} />
                        <Tile label="Time in Tirion" value={durationOrNull(time.ms)} sub={time.share != null ? `${time.share}% of the played time` : null} />
                        <Tile label="One session was enough" value={oneGo ? `${oneGo.done} of ${oneGo.of}` : NOT_RECORDED} sub={oneGo ? "subtasks were done in one go" : null} />
                        <Tile label="Tokens" value={tokens ? tokens.total : NOT_RECORDED} sub={tokens ? tokenSub(tokens) : null} />
                    </div>
                    <SessionTable rows={rows} />
                </div>
                <aside className="run-tirion-side" aria-labelledby="run-tirion-did">
                    <h3 id="run-tirion-did" className="run-subtitle">What Tirion did</h3>
                    <ActionBars rows={actionRows(sessions)} />
                    {tokens?.usd != null && <p className="muted small">The dollar value is Tirion&apos;s own estimate.</p>}
                </aside>
            </div>
        </section>
    );
}
