import { gateColumns, gateSummary } from "../../report-gates.js";
import { Chip } from "../Chip.jsx";

function Measure({ measure }) {
    return (
        <div className={measure.isFailed ? "is-failed" : undefined}>
            <dt>{measure.label}</dt>
            <dd>
                <b>{measure.value}</b>
                {measure.limit && <span className="small muted">{measure.limit}</span>}
                {measure.isFailed && <span className="gate-miss">Not met</span>}
            </dd>
        </div>
    );
}

function GateColumn({ gate }) {
    return (
        <section className="gate-column">
            <div className="gate-head">
                <h3>{gate.name}</h3>
                <Chip kind={gate.tone}>{gate.label}</Chip>
            </div>
            {gate.checked && <p className="small muted">{gate.checked}</p>}
            {gate.measures.length > 0 && (
                <dl>{gate.measures.map((measure) => <Measure key={measure.metric} measure={measure} />)}</dl>
            )}
            <p className="small muted gate-foot">
                {gate.main}
                {gate.url && <a href={gate.url} target="_blank" rel="noopener noreferrer">Open in Sonar</a>}
            </p>
        </section>
    );
}

export function GatesCard({ rows, nowIso }) {
    return (
        <section className="card report-card" aria-labelledby="report-gates">
            <div className="report-head">
                <div>
                    <h2 id="report-gates">Sonar quality gate</h2>
                    <p className="small muted">New code of everything merged into each integration branch</p>
                </div>
                <span className="report-mono">{gateSummary(rows)}</span>
            </div>
            <div className="gate-columns">
                {gateColumns(rows, nowIso).map((gate) => <GateColumn key={gate.id} gate={gate} />)}
            </div>
        </section>
    );
}
