import { useState } from "react";
import { moveTask } from "../api.js";
import { ErrorNote } from "./ErrorNote.jsx";
import { formatClock, statusLabel, waitText } from "../format.js";
import { COLUMN_TITLES } from "../../columns.js";

// Runs one change to the task, then asks the page to reload. Keeps the error text on failure.
export function useTaskAction(onDone) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    async function run(action) {
        setBusy(true);
        setError(null);
        try {
            await action();
            onDone();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setBusy(false);
        }
    }

    return { busy, error, run };
}

const NEXT_STAGE = { build: "validation", validation: "in_pr" };

function pauseText(task) {
    const wait = waitText(task.wait_code);
    if (!wait) return null;
    const again = formatClock(task.resume_at);
    return [`Paused: ${wait}.`, again ? `Tries again at ${again}.` : null].filter(Boolean).join(" ");
}

function StatusText({ task, project, module }) {
    const pause = pauseText(task);
    return (
        <div className="task-status">
            <p>
                <strong>Status: </strong>{statusLabel(task, module)}
            </p>
            {pause && <p>{pause}</p>}
            {project?.state === "paused" && task.merged_at == null && (
                <p className="muted">This project is off, so nothing starts by itself.</p>
            )}
        </div>
    );
}

function MoveButtons({ task, busy, run }) {
    const column = task.column;
    const isDone = task.run_status === "done";
    const nextStage = NEXT_STAGE[column];
    const showNext = isDone && !task.autopilot && nextStage;
    const moves = [];
    if (column === "todo") moves.push({ label: "Start now", to: "build" });
    if (column === "on_hold" && task.held_from) moves.push({ label: "Resume", to: task.held_from });
    if (showNext) moves.push({ label: `Next stage: ${COLUMN_TITLES[nextStage]}`, to: nextStage });
    if (column !== "todo" && column !== "on_hold" && column !== "in_pr") moves.push({ label: "Put on hold", to: "on_hold" });
    if (column !== "todo") moves.push({ label: "Back to To Do", to: "todo" });
    if (!moves.length) return null;
    return (
        <div className="row task-moves">
            {moves.map((move) => (
                <button
                    key={move.label}
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => run(() => moveTask(task.id, move.to))}
                >
                    {move.label}
                </button>
            ))}
        </div>
    );
}

// Status line and allowed moves for a subtask that does not need you.
export function TaskActions({ task, project, module, onChanged }) {
    const { busy, error, run } = useTaskAction(onChanged);
    return (
        <section className="card task-actions" aria-labelledby="task-actions-heading">
            <h2 id="task-actions-heading" className="section-title">Moves</h2>
            <StatusText task={task} project={project} module={module} />
            <MoveButtons task={task} busy={busy} run={run} />
            <ErrorNote message={error} />
        </section>
    );
}
