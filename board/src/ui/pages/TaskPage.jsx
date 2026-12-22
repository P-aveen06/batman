import { useState } from "react";
import { getEvents, getTask } from "../api.js";
import { AskedPanel, PlannerChecks } from "../components/TaskEdit.jsx";
import { NeedsYouPanel } from "../components/NeedsYouPanel.jsx";
import { TaskActions } from "../components/TaskActions.jsx";
import { TaskSessions } from "../components/TaskSessions.jsx";
import { TaskTimeline } from "../components/TaskTimeline.jsx";
import { Chip } from "../components/Chip.jsx";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { href } from "../router.js";
import { usePoll } from "../use-poll.js";
import "../styles/task.css";

const TYPE_LABELS = { feature: "Feature", bug: "Bug", chore: "Chore" };

async function loadTask(id) {
    const [detail, events] = await Promise.all([getTask(id), getEvents(id)]);
    return { ...detail, events };
}

function Breadcrumb({ project, module, task }) {
    const projectName = project?.name ?? "Project";
    return (
        <nav aria-label="Breadcrumb" className="breadcrumb">
            {project && <a href={href("modules", { project: project.id })}>{projectName}</a>}
            {module ? (
                <>
                    <span aria-hidden="true"> / </span>
                    <a href={href("modules", { project: project?.id })}>{module.title}</a>
                    {typeof task.module_position === "number" && typeof module.total === "number" && (
                        <span> / Subtask {task.module_position} of {module.total}</span>
                    )}
                </>
            ) : (
                <span> / Single subtask</span>
            )}
        </nav>
    );
}

function TaskHeader({ task, project, module }) {
    return (
        <header className="task-header">
            <Breadcrumb project={project} module={module} task={task} />
            <div className="task-title-row">
                <h1 className="task-title">{task.title}</h1>
                {task.type && TYPE_LABELS[task.type] && <Chip kind="wait">{TYPE_LABELS[task.type]}</Chip>}
                <Chip kind={task.autopilot ? "run" : "wait"}>{task.autopilot ? "Autopilot on" : "Autopilot off"}</Chip>
            </div>
        </header>
    );
}

function TaskView({ data, reload, editing, onEditing }) {
    const { task, project, module, blocks, spans, sessions, events } = data;
    const needsYou = task.run_status === "needs_you";
    return (
        <>
            <TaskHeader task={task} project={project} module={module} />
            {needsYou
                ? <NeedsYouPanel task={task} blocks={blocks} project={project} onChanged={reload} />
                : <TaskActions task={task} project={project} module={module} onChanged={reload} />}
            <div className="task-columns">
                <div className="task-column">
                    <AskedPanel task={task} editing={editing} onEditing={onEditing} onSaved={reload} />
                    <PlannerChecks checks={task.acceptance_checks} />
                </div>
                <div className="task-column">
                    <TaskTimeline taskId={task.id} spans={spans} events={events} onPosted={reload} />
                </div>
            </div>
            <TaskSessions sessions={sessions} />
        </>
    );
}

export default function TaskPage({ params }) {
    const taskId = params?.task;
    const [editing, setEditing] = useState(false);
    const poll = usePoll(() => loadTask(taskId), { deps: [taskId], isPaused: editing });
    const data = poll.data;

    if (!data) {
        return (
            <div className="page task-page">
                {poll.error ? <ErrorNote message={poll.error} /> : <p className="muted">Loading…</p>}
            </div>
        );
    }

    return (
        <div className="page task-page">
            <ErrorNote message={poll.error} />
            <TaskView data={data} reload={poll.reload} editing={editing} onEditing={setEditing} />
        </div>
    );
}
