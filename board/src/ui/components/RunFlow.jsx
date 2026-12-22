import { useState } from "react";
import { Chip } from "./Chip.jsx";
import { formatDayClock } from "../format.js";

function TaskList({ tasks }) {
    return (
        <ul className="run-flow-tasks">
            {tasks.map((task) => (
                <li key={task.key} className="run-flow-task">
                    <span>{task.title}</span>
                    <span className="muted small">{task.project}</span>
                    <Chip kind={task.outcome[1]}>{task.outcome[0]}</Chip>
                </li>
            ))}
        </ul>
    );
}

function FlowTasks({ tasks }) {
    const [open, setOpen] = useState(false);
    if (tasks.length === 0) return null;
    const count = tasks.length;
    return (
        <>
            <button type="button" className="btn-link run-flow-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? `Hide ${count} subtasks` : `Show ${count} subtasks`}
            </button>
            {open && <TaskList tasks={tasks} />}
        </>
    );
}

function FlowItem({ item, nowIso }) {
    return (
        <li className={`run-flow-item run-flow-${item.kind}`}>
            <time className="run-flow-time" dateTime={item.time}>{formatDayClock(item.time, new Date(nowIso))}</time>
            <span className="run-flow-marker" aria-hidden="true" />
            <div className="run-flow-body">
                <h3 className="run-flow-title">{item.title}</h3>
                {item.lines.map((line) => <p key={line} className="run-flow-line">{line}</p>)}
                <FlowTasks tasks={item.tasks} />
            </div>
        </li>
    );
}

export function RunFlow({ items, nowIso }) {
    return (
        <section aria-labelledby="run-flow-title" className="card run-flow">
            <h2 id="run-flow-title" className="run-section-title">What happened, from start to now</h2>
            <ol className="run-flow-list">
                {items.map((item) => <FlowItem key={item.key} item={item} nowIso={nowIso} />)}
            </ol>
        </section>
    );
}
