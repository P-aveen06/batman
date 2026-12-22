const LEVELS = [0, 1, 2, 3, 4];

function StripRow({ row, isStop }) {
    return (
        <tr className={isStop ? "is-stop" : undefined}>
            <th scope="row">{row.name}</th>
            {row.cells.map((cell) => (
                <td key={cell.start} title={`${row.name}, ${cell.label}`}>
                    <i className={`level-${cell.level}`} />
                    <span className="sr-only">{cell.label}</span>
                </td>
            ))}
            <td className="strip-total">{row.total}</td>
        </tr>
    );
}

export function TirionStrip({ strip, period }) {
    const every = Math.max(1, Math.ceil(strip.labels.length / 12));
    return (
        <section className="card report-card" aria-labelledby="report-strip">
            <div className="report-head">
                <div>
                    <h2 id="report-strip">When did Tirion write code?</h2>
                    <p className="small muted">Time in Tirion sessions, one box for every {strip.cellText}, {period}</p>
                </div>
                <p className="strip-scale" aria-hidden="true">
                    Less {LEVELS.map((level) => <i key={level} className={`level-${level}`} />)} More
                </p>
            </div>
            {strip.rows.length === 0 ? <p className="muted">No Tirion session was recorded.</p> : (
                <div className="table">
                    <table className="strip">
                        <tbody>
                            {strip.rows.map((row) => <StripRow key={row.id} row={row} />)}
                            {strip.stops && <StripRow row={strip.stops} isStop />}
                        </tbody>
                        <tfoot aria-hidden="true">
                            <tr>
                                <td />
                                {strip.labels.map((label, index) => (
                                    <td key={`${index}-${label}`}>{index % every === 0 && <span>{label}</span>}</td>
                                ))}
                                <td className="strip-total">in total</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            )}
        </section>
    );
}
