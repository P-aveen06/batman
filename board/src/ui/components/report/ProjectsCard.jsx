import { href } from "../../router.js";
import { NOT_RECORDED, gateView } from "../../run-log-model.js";

function DoneBar({ done }) {
    if (!done) return NOT_RECORDED;
    const share = done.total > 0 ? (done.merged / done.total) * 100 : 0;
    return (
        <>
            <span className="done-bar" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
            <span className="small muted">{done.merged} of {done.total}</span>
        </>
    );
}

export function ProjectsCard({ rows }) {
    return (
        <section className="card report-card" aria-labelledby="report-projects">
            <h2 id="report-projects">Projects</h2>
            <div className="table">
                <table className="report-table">
                    <thead>
                        <tr>
                            <th scope="col">Project</th>
                            <th scope="col">Merged</th>
                            <th scope="col">Average</th>
                            <th scope="col">Whole project</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.id} className={row.gate?.status === "failed" ? "is-failed" : undefined}>
                                <th scope="row">
                                    <a href={href("modules", { project: row.id })}>{row.name}</a>
                                    <span className="report-gate">Sonar: {gateView(row.gate).label.toLowerCase()}</span>
                                </th>
                                <td>{row.merged}</td>
                                <td>{row.average ?? "–"}</td>
                                <td><DoneBar done={row.done} /></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
