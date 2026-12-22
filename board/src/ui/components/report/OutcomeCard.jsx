import { plural } from "../../format.js";

const RADIUS = 52;
const LENGTH = 2 * Math.PI * RADIUS;
const GAP = 3;

function ringParts(groups, total) {
    let before = 0;
    return groups.filter((group) => group.count > 0).map((group) => {
        const length = (group.count / total) * LENGTH;
        const part = { id: group.id, length: group.count === total ? LENGTH : Math.max(1, length - GAP), offset: -before };
        before += length;
        return part;
    });
}

function Tile({ label, value, sub }) {
    return (
        <div className="report-tile">
            <p>{label}</p>
            <strong>{value}</strong>
            <span>{sub}</span>
        </div>
    );
}

export function OutcomeCard({ groups, tirion, firstTry }) {
    const total = groups.reduce((sum, group) => sum + group.count, 0);
    return (
        <section className="card report-card" aria-labelledby="report-outcomes">
            <h2 id="report-outcomes">How they ended</h2>
            <div className="ring">
                <svg viewBox="0 0 128 128" aria-hidden="true" focusable="false">
                    <circle className="ring-base" cx="64" cy="64" r={RADIUS} />
                    {ringParts(groups, total).map((part) => (
                        <circle
                            key={part.id}
                            className={`ring-part is-${part.id}`}
                            cx="64"
                            cy="64"
                            r={RADIUS}
                            strokeDasharray={`${part.length} ${LENGTH - part.length}`}
                            strokeDashoffset={part.offset}
                            transform="rotate(-90 64 64)"
                        />
                    ))}
                </svg>
                <p><strong>{total}</strong>{plural(total, "subtask").replace(/^\d+ /, "")}</p>
            </div>
            <ul className="ring-legend">
                {groups.map((group) => (
                    <li key={group.id}><i className={`is-${group.id}`} />{group.label}<b>{group.count}</b></li>
                ))}
            </ul>
            <div className="report-tiles">
                <Tile label="Tirion sessions" value={tirion.count} sub={tirion.tokens} />
                {firstTry && <Tile label="Merged first try" value={firstTry.value} sub={firstTry.sub} />}
            </div>
        </section>
    );
}
