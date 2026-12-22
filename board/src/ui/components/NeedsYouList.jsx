import { plural } from "../format.js";
import { href } from "../router.js";

export function NeedsYouList({ items }) {
    if (items.length === 0) return null;
    const heading = `${plural(items.length, "subtask")} ${items.length === 1 ? "needs" : "need"} you`;
    return (
        <section className="card needs-you" aria-labelledby="needs-you-heading">
            <div className="needs-you-head">
                <h2 id="needs-you-heading">{heading}</h2>
                <span className="muted small">Subtasks that don't depend on these can still run.</span>
            </div>
            <ul className="needs-you-list">
                {items.map((item) => (
                    <li key={item.id} className="needs-you-item">
                        <div className="needs-you-text">
                            <p className="needs-you-title">{item.title}</p>
                            <p className="muted">{item.why}</p>
                            <p className="small muted">{item.place}</p>
                        </div>
                        <a className="btn-secondary" href={href("task", { task: item.id })}>
                            {item.action}
                            <span className="sr-only"> for {item.place}</span>
                        </a>
                    </li>
                ))}
            </ul>
        </section>
    );
}
