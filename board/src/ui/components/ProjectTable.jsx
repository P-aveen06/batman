export function ProjectTable({ rows }) {
    return (
        <section aria-labelledby="run-projects-title" className="card run-projects">
            <h2 id="run-projects-title" className="run-section-title">By project</h2>
            <div className="table">
                <table>
                    <thead>
                        <tr>
                            <th scope="col">Project</th>
                            <th scope="col" className="num">Played</th>
                            <th scope="col" className="num">Merged</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.id} className={row.isOff ? "is-off" : undefined}>
                                <th scope="row">
                                    <span className="run-project-name">{row.name}</span>
                                    {row.lines.map((line) => <span key={line} className="muted small run-project-line">{line}</span>)}
                                </th>
                                <td className="num">{row.played}</td>
                                <td className="num">{row.merged}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="muted small">Played counts only the time a subtask was being worked on.</p>
        </section>
    );
}
