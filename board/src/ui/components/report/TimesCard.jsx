export function TimesCard({ times }) {
    const most = times ? Math.max(...times.bins.map((bin) => bin.count)) : 0;
    return (
        <section className="card report-card" aria-labelledby="report-times">
            <h2 id="report-times">Time per subtask</h2>
            {times ? (
                <>
                    <p className="times-average"><strong>{times.average}</strong> on average</p>
                    <p className="small muted">The longest took {times.longest}.</p>
                    <ul className="times-bars" aria-label="Merged subtasks by minutes played">
                        {times.bins.map((bin) => (
                            <li key={bin.label}>
                                <b>{bin.count}</b>
                                <i style={{ height: `${(bin.count / most) * 100}%` }} />
                                <span>{bin.label}</span>
                            </li>
                        ))}
                    </ul>
                    <p className="small muted">Merged subtasks, by minutes played</p>
                </>
            ) : (
                <p className="muted">No subtask is merged yet.</p>
            )}
        </section>
    );
}
