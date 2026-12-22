import { useState } from "react";
import { blockerView } from "../../blockers.js";
import { plural } from "../../format.js";
import { href } from "../../router.js";
import { NeedsYouPanel } from "../NeedsYouPanel.jsx";
import { ErrorNote } from "../ErrorNote.jsx";

const SHOWN = 5;

const placeOf = ({ project, module }) => (module ? `${project.name}, ${module.title}` : project.name);

function OpenItem({ detail, onChanged }) {
    const { task, blocks, project } = detail;
    return (
        <li className="you-open">
            <p className="you-place">{placeOf(detail)}</p>
            <a className="you-title" href={href("task", { task: task.id })}>{task.title}</a>
            <NeedsYouPanel task={task} blocks={blocks} project={project} onChanged={onChanged} />
        </li>
    );
}

function ClosedItem({ detail, onOpen }) {
    return (
        <li>
            <button type="button" className="you-row" aria-expanded="false" onClick={onOpen}>
                <span className="you-title">{detail.task.title}</span>
                <span className="small muted">{blockerView(detail.task).title}</span>
                <span className="small muted">{placeOf(detail)}</span>
            </button>
        </li>
    );
}

function YouList({ details, onChanged }) {
    const [chosen, setChosen] = useState(null);
    const [isAll, setAll] = useState(false);
    const openId = details.some((detail) => detail.task.id === chosen) ? chosen : details[0].task.id;
    const shown = isAll ? details : details.slice(0, SHOWN);
    return (
        <>
            <ul className="you-list">
                {shown.map((detail) => (detail.task.id === openId
                    ? <OpenItem key={detail.task.id} detail={detail} onChanged={onChanged} />
                    : <ClosedItem key={detail.task.id} detail={detail} onOpen={() => setChosen(detail.task.id)} />))}
            </ul>
            {shown.length < details.length && (
                <button type="button" className="btn-link" onClick={() => setAll(true)}>Show all {details.length}</button>
            )}
        </>
    );
}

export function NeedsYouCard({ poll, count, details, cardRef }) {
    let body = <p className="muted">Nothing needs you.</p>;
    if (details.length > 0) body = <YouList details={details} onChanged={poll.reload} />;
    else if (count > 0 && poll.isLoading) body = <p className="muted">Loading…</p>;
    return (
        <section className="card report-card report-you" aria-labelledby="report-you" ref={cardRef} tabIndex={-1}>
            <div className="report-head">
                <h2 id="report-you">Needs you</h2>
                {count > 0 && <span className="report-mono">{plural(count, "subtask")}</span>}
            </div>
            <ErrorNote message={poll.error} />
            {body}
        </section>
    );
}
