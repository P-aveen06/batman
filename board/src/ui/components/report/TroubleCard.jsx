import { href } from "../../router.js";

export function TroubleCard({ items }) {
    return (
        <section className="card report-card" aria-labelledby="report-trouble">
            <div className="report-head">
                <h2 id="report-trouble">What went wrong</h2>
                <a href={href("runLog")}>Run log</a>
            </div>
            {items.length === 0 && <p className="muted">The board recorded no stop, no extra try and no unfinished session.</p>}
            <ul className="trouble-list">
                {items.map((item) => (
                    <li key={item.id}>
                        <h3>{item.title}</h3>
                        {item.lines.map((line) => <p key={line}>{line}</p>)}
                    </li>
                ))}
            </ul>
        </section>
    );
}
