import { useState } from "react";
import { plural } from "../../format.js";
import { href } from "../../router.js";

const SHOWN = 6;

function BuiltProject({ project }) {
    const [isAll, setAll] = useState(false);
    const shown = isAll ? project.tasks : project.tasks.slice(0, SHOWN);
    return (
        <section>
            <h3>{project.name} <span className="muted">{project.tasks.length}</span></h3>
            <ol>
                {shown.map((task) => (
                    <li key={task.id}>
                        <span className="report-mono">{task.clock}</span>
                        <span>
                            <a href={href("task", { task: task.id })}>{task.title}</a>
                            {task.module && <span className="small muted">{task.module}</span>}
                        </span>
                    </li>
                ))}
            </ol>
            {shown.length < project.tasks.length && (
                <button type="button" className="btn-link" onClick={() => setAll(true)}>
                    Show {plural(project.tasks.length - shown.length, "more", "more")}
                </button>
            )}
        </section>
    );
}

export function BuiltCard({ projects }) {
    return (
        <section className="card report-card" aria-labelledby="report-built">
            <h2 id="report-built">What was built</h2>
            {projects.length === 0 && <p className="muted">No subtask is merged yet.</p>}
            <div className="built-columns">
                {projects.map((project) => <BuiltProject key={project.id} project={project} />)}
            </div>
        </section>
    );
}
