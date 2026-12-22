import { Chip } from "./Chip.jsx";
import { gateView, mainLine } from "../run-log-model.js";

function GateEntry({ row }) {
    const gate = gateView(row.integration);
    return (
        <li className="run-gate">
            <div className="run-gate-head">
                <span className="run-gate-name">{row.name}</span>
                <Chip kind={gate.tone}>{gate.label}</Chip>
            </div>
            {gate.checked && <p className="muted small">{gate.checked}</p>}
            {gate.conditions.length > 0 && (
                <ul className="run-gate-conditions">
                    {gate.conditions.map((c) => <li key={c.key} className="small">{c.text}</li>)}
                </ul>
            )}
            <div className="run-gate-foot">
                <span className="muted small">{mainLine(row.main)}</span>
                {gate.url && (
                    <a className="btn-link" href={gate.url} target="_blank" rel="noopener noreferrer">Open in Sonar</a>
                )}
            </div>
        </li>
    );
}

export function GateCard({ rows }) {
    return (
        <section aria-labelledby="run-gate-title" className="card run-gates">
            <h2 id="run-gate-title" className="run-section-title">Sonar quality gate</h2>
            <p className="muted small">Everything merged into each integration branch</p>
            {rows.length === 0 && <p className="muted">No projects yet.</p>}
            <ul className="run-gate-list">
                {rows.map((row) => <GateEntry key={row.id} row={row} />)}
            </ul>
        </section>
    );
}
