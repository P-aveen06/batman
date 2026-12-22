import { useMemo, useState } from "react";
import { Chip } from "../components/Chip.jsx";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { ProgressBar } from "../components/ProgressBar.jsx";
import { ProjectHeader, ProjectMissing } from "../components/ProjectHeader.jsx";
import {
    defaultOpen, groupByModule, moduleChip, nextTaskId, orderModules, progressKinds,
    subtaskRows, typeLabel, withTasks,
} from "../board-model.js";
import { plural } from "../format.js";
import { isAutopilotOff } from "../autopilot-model.js";
import { href } from "../router.js";
import { useProjectFeed } from "../use-board.js";
import "../styles/modules.css";

const NO_TASKS = [];

function criteriaText(task) {
    if (!Array.isArray(task.acceptance_criteria)) return null;
    return plural(task.acceptance_criteria.length, "acceptance criterion", "acceptance criteria");
}

function numberPrefix(task) {
    return typeof task.module_position === "number" ? `${task.module_position}. ` : "";
}

function SubtaskList({ rows, label }) {
    return (
        <ol className="subtask-list" aria-label={label}>
            {rows.map(({ task, label: status }) => (
                <li key={task.id} className="subtask-row">
                    <a className="subtask-title" href={href("task", { task: task.id })}>
                        {numberPrefix(task)}{task.title}
                    </a>
                    <span className="subtask-type">{typeLabel(task.type)}</span>
                    <span className="subtask-criteria">{criteriaText(task)}</span>
                    {isAutopilotOff(task) && <span className="subtask-autopilot">Autopilot off</span>}
                    <Chip kind={status.kind}>{status.text}</Chip>
                </li>
            ))}
        </ol>
    );
}

function ModuleItem({ module, number, rows, open, onToggle }) {
    const chip = moduleChip(module);
    const listId = `module-${module.id}-subtasks`;
    return (
        <li className="module-item">
            <div className="module-head">
                <button
                    type="button"
                    className="module-toggle"
                    aria-expanded={open}
                    aria-controls={listId}
                    onClick={onToggle}
                >
                    <span className="module-number" aria-hidden="true">{number}</span>
                    <span className="module-text">
                        <span className="module-name">{module.title}</span>
                        {module.goal && <span className="module-goal">{module.goal}</span>}
                    </span>
                </button>
                <div className="module-meta">
                    <div className="module-progress">
                        <span className="module-progress-text">{module.merged} of {module.total} merged</span>
                        <ProgressBar segments={progressKinds(rows)} />
                    </div>
                    <Chip kind={chip.kind}>{chip.text}</Chip>
                </div>
            </div>
            {open && (
                <div id={listId} className="module-subtasks">
                    <SubtaskList rows={rows} label={`Subtasks of ${module.title}`} />
                </div>
            )}
        </li>
    );
}

function FinishedModules({ items, open, onToggle }) {
    return (
        <section className="card finished-modules" aria-label="Finished modules">
            <button type="button" className="finished-toggle" aria-expanded={open} aria-controls="finished-list" onClick={onToggle}>
                <span>{plural(items.length, "finished module")}</span>
                <span className="finished-action">{open ? "Hide" : "Show"}</span>
            </button>
            {open && (
                <ol id="finished-list" className="finished-list">
                    {items.map(({ module, number }) => (
                        <li key={module.id}>
                            {number}. {module.title}, {plural(module.merged, "subtask")} merged
                        </li>
                    ))}
                </ol>
            )}
        </section>
    );
}

function SingleSubtasks({ tasks, projectId, nextId }) {
    const rows = useMemo(() => subtaskRows({ tasks }, nextId), [tasks, nextId]);
    return (
        <section className="single-subtasks" aria-labelledby="single-subtasks-heading">
            <div className="single-subtasks-head">
                <h2 id="single-subtasks-heading">Single subtasks</h2>
                <a className="btn-link" href={href("newTask", { project: projectId })}>Add a single subtask</a>
            </div>
            {rows.length === 0 ? <p className="muted">No single subtasks.</p> : <SubtaskList rows={rows} label="Single subtasks" />}
        </section>
    );
}

function ModuleSections({ ordered, tasksFor, nextId, isOpen, toggle }) {
    const [showFinished, setShowFinished] = useState(false);
    const numbered = ordered.map((module, index) => ({ module, number: index + 1 }));
    const finished = numbered.filter(({ module }) => module.status === "done");
    const active = numbered.filter(({ module }) => module.status !== "done");
    return (
        <>
            {finished.length > 0 && (
                <FinishedModules items={finished} open={showFinished} onToggle={() => setShowFinished((value) => !value)} />
            )}
            <ol className="module-list">
                {active.map(({ module, number }) => (
                    <ModuleItem
                        key={module.id}
                        module={module}
                        number={number}
                        rows={subtaskRows(tasksFor(module), nextId)}
                        open={isOpen(module)}
                        onToggle={() => toggle(module)}
                    />
                ))}
            </ol>
        </>
    );
}

function useModuleView(feed) {
    const [toggles, setToggles] = useState({});
    const groups = useMemo(() => groupByModule(feed.taskList), [feed.taskList]);
    const hasTasks = feed.tasks.data !== null;
    const tasksFor = (module) => (
        withTasks(module, hasTasks ? groups.get(module.id) ?? NO_TASKS : module.tasks ?? NO_TASKS)
    );
    const isOpen = (module) => toggles[module.id] ?? defaultOpen(module);
    const toggle = (module) => setToggles((current) => ({ ...current, [module.id]: !isOpen(module) }));
    return { tasksFor, isOpen, toggle };
}

export default function ModulesPage({ params }) {
    const projectId = params.project;
    const feed = useProjectFeed(projectId);
    const view = useModuleView(feed);
    const nextId = nextTaskId(feed.status.data, projectId);
    const ordered = useMemo(() => orderModules(feed.modules.data ?? []), [feed.modules.data]);
    const loose = useMemo(() => feed.taskList.filter((task) => !task.module_id), [feed.taskList]);

    if (!feed.project) {
        return <div className="page"><ProjectMissing projects={feed.projects} /></div>;
    }
    const project = feed.project;
    const error = feed.modules.error ?? feed.tasks.error;
    return (
        <div className="page modules-page">
            <ProjectHeader project={project} view="modules" onChanged={feed.reloadAll} />
            <div className="modules-intro">
                <div className="modules-intro-text">
                    <p>Modules run from top to bottom, and subtasks run in order. If a subtask needs you, its module waits and the next module goes ahead, unless it needs the stuck one.</p>
                    {project.state !== "running" && (
                        <p className="modules-off-note">This project is off, so nothing starts by itself.</p>
                    )}
                </div>
                <a className="btn-secondary" href={href("newModule", { project: projectId })}>Add a module</a>
            </div>
            <ErrorNote message={error} />
            {feed.modules.isLoading && !feed.modules.data && <p>Loading…</p>}
            {feed.modules.data && ordered.length === 0 && <p>No modules yet.</p>}
            {ordered.length > 0 && (
                <ModuleSections
                    ordered={ordered}
                    tasksFor={view.tasksFor}
                    nextId={nextId}
                    isOpen={view.isOpen}
                    toggle={view.toggle}
                />
            )}
            {feed.tasks.data && <SingleSubtasks tasks={loose} projectId={projectId} nextId={nextId} />}
        </div>
    );
}
