import { useEffect, useId, useRef, useState } from "react";
import { createModule, getModules, getProjects } from "../api.js";
import { AutopilotCard } from "../components/AutopilotCard.jsx";
import { CriteriaList } from "../components/CriteriaList.jsx";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { SubtaskEditor } from "../components/SubtaskEditor.jsx";
import { Switch } from "../components/Switch.jsx";
import { navigate } from "../router.js";
import {
    buildModuleBody,
    draftProblems,
    emptyDraft,
    emptySubtask,
    insertAt,
    moveItem,
    removeAt,
    requestPreview,
    splitLines,
    subtaskButtonLabel,
    toggleValue,
    updateAt,
    criteriaCountLabel,
    moduleKey,
} from "../module-draft.js";
import { plural } from "../format.js";
import { usePoll } from "../use-poll.js";
import "../styles/new-module.css";

function Pills({ label, options, onPick }) {
    return (
        <div className="pill-group" role="group" aria-label={label}>
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    className="pill"
                    aria-pressed={option.on}
                    onClick={() => onPick(option.value)}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}

function ModuleOptions({ draft, modules, onChange }) {
    const id = useId();
    const [showNeeds, setShowNeeds] = useState(false);
    const [showCriteria, setShowCriteria] = useState(false);
    const names = draft.depends_on
        .map((key) => modules.find((module) => module.key === key)?.title)
        .filter(Boolean);
    const count = draft.criteria.filter((text) => text.trim()).length;
    const needsLabel = names.length ? `After: ${names.join(", ")}` : "Needs another module first?";
    const criteriaLabel = count
        ? plural(count, "module-wide criterion", "module-wide criteria")
        : "Add module-wide criteria";
    return (
        <div className="module-options">
            <button type="button" className="btn-link" aria-expanded={showNeeds} onClick={() => setShowNeeds(!showNeeds)}>
                {needsLabel}
            </button>
            <button type="button" className="btn-link" aria-expanded={showCriteria} onClick={() => setShowCriteria(!showCriteria)}>
                {criteriaLabel}
            </button>
            {showNeeds && (
                <div className="options-panel">
                    <span className="options-title" id={`${id}-needs`}>Which modules must finish first?</span>
                    <Pills
                        label="Modules that must finish first"
                        options={modules.map((module) => ({
                            value: module.key,
                            label: module.title,
                            on: draft.depends_on.includes(module.key),
                        }))}
                        onPick={(key) => onChange({ depends_on: toggleValue(draft.depends_on, key) })}
                    />
                    {!modules.length && <p className="muted small">This project has no modules yet.</p>}
                </div>
            )}
            {showCriteria && (
                <div className="options-panel">
                    <CriteriaList
                        label="The whole module is done when"
                        items={draft.criteria}
                        onChange={(criteria) => onChange({ criteria })}
                    />
                </div>
            )}
        </div>
    );
}

function SubtaskRow({ index, subtask, selected, count, inputId, onSelect, onTitle, onKey, onMove, onRemove, isFirst, isLast }) {
    return (
        <li className={selected ? "subtask-row is-selected" : "subtask-row"}>
            <span className="subtask-number" aria-hidden="true">{index + 1}</span>
            <input
                id={inputId}
                className="subtask-title-input"
                aria-label={`Subtask ${index + 1} title`}
                value={subtask.title}
                placeholder="What should be built?"
                onFocus={onSelect}
                onChange={(event) => onTitle(event.target.value)}
                onKeyDown={onKey}
            />
            {selected ? (
                <span className="subtask-tools">
                    <button type="button" className="row-icon" aria-label={`Move subtask ${index + 1} up`} disabled={isFirst} onClick={() => onMove(-1)}>↑</button>
                    <button type="button" className="row-icon" aria-label={`Move subtask ${index + 1} down`} disabled={isLast} onClick={() => onMove(1)}>↓</button>
                    <button type="button" className="row-icon" aria-label={`Remove subtask ${index + 1}`} onClick={onRemove}>×</button>
                </span>
            ) : (
                <button type="button" className="subtask-count" aria-label={`Open subtask ${index + 1}`} onClick={onSelect}>{count}</button>
            )}
        </li>
    );
}

function ApiRequest({ draft, project, onKeyChange }) {
    const id = useId();
    const current = { ...draft, project };
    const body = buildModuleBody(current);
    const [copied, setCopied] = useState(false);

    async function copy() {
        try {
            await navigator.clipboard.writeText(requestPreview(current));
            setCopied(true);
        } catch {
            setCopied(false);
        }
    }

    return (
        <div className="api-request">
            <div className="field api-request-key">
                <label htmlFor={`${id}-key`}>Key (made from the title, you can change it)</label>
                <input
                    id={`${id}-key`}
                    className="input"
                    value={moduleKey(draft)}
                    onChange={(event) => onKeyChange(event.target.value)}
                />
            </div>
            <pre className="api-request-code">{requestPreview(current)}</pre>
            <p className="small muted" role="status">{copied ? "Copied." : plural(body.tasks.length, "subtask", "subtasks")}</p>
            <button type="button" className="btn-secondary" onClick={copy}>Copy request</button>
        </div>
    );
}

function autopilotLine(on) {
    return on ? "Subtasks run in order without you." : "You move each subtask to its next stage yourself.";
}

function nextFocusId(prefix, index) {
    return `${prefix}-task-${index}`;
}

export default function NewModulePage({ params }) {
    const prefix = useId();
    const [draft, setDraft] = useState(() => emptyDraft());
    const [selected, setSelected] = useState(0);
    const [quick, setQuick] = useState("");
    const [showApi, setShowApi] = useState(false);
    const [showAutopilot, setShowAutopilot] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const pendingFocus = useRef(null);

    const projectsPoll = usePoll(getProjects, { intervalMs: 30000 });
    const projects = projectsPoll.data ?? [];
    const project = draft.project ?? params?.project ?? projects[0]?.id ?? null;
    const modulesPoll = usePoll(() => getModules(project), { intervalMs: 30000, deps: [project], isPaused: !project });
    const modules = project ? (modulesPoll.data ?? []) : [];

    useEffect(() => {
        const id = pendingFocus.current;
        if (!id) return;
        pendingFocus.current = null;
        document.getElementById(id)?.focus();
    });

    const tasks = draft.tasks;
    const index = Math.min(selected, tasks.length - 1);
    const current = tasks[index];
    const isLast = index >= tasks.length - 1;
    const problems = draftProblems({ ...draft, project });
    const body = buildModuleBody({ ...draft, project });

    function patchDraft(patch) {
        setDraft((previous) => ({ ...previous, ...patch }));
    }

    function patchTasks(list) {
        setDraft((previous) => ({ ...previous, tasks: list }));
    }

    function patchSubtask(i, patch) {
        patchTasks(updateAt(tasks, i, patch));
    }

    function pickProject(id) {
        patchDraft({ project: id, depends_on: id === project ? draft.depends_on : [] });
    }

    function addSubtask(title) {
        const next = insertAt(tasks, tasks.length, [emptySubtask(title)]);
        patchTasks(next);
        setSelected(next.length - 1);
        return next.length - 1;
    }

    function handleQuickKey(event) {
        if (event.key !== "Enter") return;
        event.preventDefault();
        const value = quick.trim();
        if (!value) return;
        setQuick("");
        addSubtask(value);
        pendingFocus.current = `${prefix}-quick`;
    }

    function handleQuickPaste(event) {
        const lines = splitLines(event.clipboardData.getData("text"));
        if (lines.length < 2) return;
        event.preventDefault();
        const items = lines.map((line) => emptySubtask(line));
        patchTasks(insertAt(tasks, tasks.length, items));
        setQuick("");
        setSelected(tasks.length + items.length - 1);
        pendingFocus.current = `${prefix}-quick`;
    }

    function handleTitleKey(event, i) {
        const title = tasks[i].title.trim();
        if (event.key === "Enter") {
            event.preventDefault();
            if (!title) return;
            patchTasks(insertAt(tasks, i + 1, [emptySubtask("")]));
            setSelected(i + 1);
            pendingFocus.current = nextFocusId(prefix, i + 1);
        } else if (event.key === "Backspace" && !tasks[i].title) {
            event.preventDefault();
            removeSubtask(i);
        }
    }

    function removeSubtask(i) {
        const next = removeAt(tasks, i);
        const target = Math.min(Math.max(i - 1, 0), next.length - 1);
        patchTasks(next);
        setSelected(Math.max(target, 0));
        pendingFocus.current = next.length ? nextFocusId(prefix, Math.max(target, 0)) : `${prefix}-quick`;
    }

    function moveSubtask(i, delta) {
        const target = i + delta;
        if (target < 0 || target >= tasks.length) return;
        patchTasks(moveItem(tasks, i, delta));
        setSelected(target);
        pendingFocus.current = nextFocusId(prefix, target);
    }

    function nextSubtask() {
        if (isLast) {
            document.getElementById(`${prefix}-quick`)?.focus();
            return;
        }
        setSelected(index + 1);
        pendingFocus.current = nextFocusId(prefix, index + 1);
    }

    async function submit() {
        if (problems.length) return;
        setSaving(true);
        setError(null);
        try {
            await createModule(project, body);
            navigate("modules", { project });
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="page new-module">
            <section className="module-head">
                <div className="field">
                    <label htmlFor={`${prefix}-title`} className="eyebrow">New module</label>
                    <input
                        id={`${prefix}-title`}
                        className="module-title-input"
                        value={draft.title}
                        placeholder="Name the module"
                        onChange={(event) => patchDraft({ title: event.target.value })}
                    />
                </div>
                <div className="field">
                    <label htmlFor={`${prefix}-goal`} className="eyebrow">Goal</label>
                    <input
                        id={`${prefix}-goal`}
                        className="module-goal-input"
                        value={draft.goal}
                        placeholder="What can people do when it’s finished?"
                        onChange={(event) => patchDraft({ goal: event.target.value })}
                    />
                </div>
                <div className="module-picks">
                    <Pills
                        label="Project"
                        options={projects.map((item) => ({ value: item.id, label: item.name, on: item.id === project }))}
                        onPick={pickProject}
                    />
                    <ModuleOptions draft={draft} modules={modules} onChange={patchDraft} />
                </div>
                {projectsPoll.error && <ErrorNote message={projectsPoll.error} />}
                {modulesPoll.error && <ErrorNote message={modulesPoll.error} />}
            </section>

            <div className="module-body">
                <section className="subtask-list-pane" aria-labelledby={`${prefix}-subtasks`}>
                    <div className="pane-head">
                        <h2 id={`${prefix}-subtasks`}>Subtasks</h2>
                        <span className="muted small">Run from top to bottom</span>
                    </div>
                    <ol className="subtask-list">
                        {tasks.map((subtask, i) => (
                            <SubtaskRow
                                key={i}
                                index={i}
                                subtask={subtask}
                                selected={i === index}
                                count={criteriaCountLabel(subtask.criteria.filter((text) => text.trim()).length)}
                                inputId={nextFocusId(prefix, i)}
                                onSelect={() => setSelected(i)}
                                onTitle={(title) => patchSubtask(i, { title })}
                                onKey={(event) => handleTitleKey(event, i)}
                                onMove={(delta) => moveSubtask(i, delta)}
                                onRemove={() => removeSubtask(i)}
                                isFirst={i === 0}
                                isLast={i === tasks.length - 1}
                            />
                        ))}
                        <li className="subtask-add">
                            <label className="sr-only" htmlFor={`${prefix}-quick`}>Add a subtask</label>
                            <input
                                id={`${prefix}-quick`}
                                className="subtask-quick-input"
                                value={quick}
                                placeholder="Add a subtask"
                                onChange={(event) => setQuick(event.target.value)}
                                onKeyDown={handleQuickKey}
                                onPaste={handleQuickPaste}
                            />
                            {quick.trim() && (
                                <button type="button" className="btn-link" onClick={() => { addSubtask(quick.trim()); setQuick(""); }}>Add</button>
                            )}
                        </li>
                    </ol>
                    <p className="muted small hint">Press Enter to add it and type the next one. Paste a list to add one subtask per line.</p>
                </section>

                <section className="subtask-detail-pane" aria-label="Subtask details">
                    {current ? (
                        <div className="subtask-detail">
                            <SubtaskEditor
                                subtask={current}
                                heading={current.title.trim() || "New subtask"}
                                onChange={(patch) => patchSubtask(index, patch)}
                            />
                            <div className="detail-actions">
                                <button type="button" className="btn-secondary" onClick={nextSubtask}>
                                    {isLast ? "Add another subtask" : "Next subtask"}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <p className="muted">Add a subtask on the left, then say here how you’ll know it’s done.</p>
                    )}
                </section>
            </div>

            <section className="submit-bar" aria-label="Autopilot and submit">
                <div className="submit-bar-row">
                    <Switch
                        checked={draft.autopilot}
                        onChange={(autopilot) => patchDraft({ autopilot })}
                        label={(
                            <span>
                                <strong>Autopilot is {draft.autopilot ? "on" : "off"}.</strong>{" "}
                                {autopilotLine(draft.autopilot)}
                            </span>
                        )}
                    />
                    <button type="button" className="btn-link" aria-expanded={showAutopilot} onClick={() => setShowAutopilot(!showAutopilot)}>
                        What Autopilot does
                    </button>
                    <div className="submit-buttons">
                        <button type="button" className="btn-secondary" aria-expanded={showApi} onClick={() => setShowApi(!showApi)}>
                            {showApi ? "Hide API request" : "Show API request"}
                        </button>
                        <button type="button" className="btn-primary" disabled={saving || problems.length > 0} onClick={submit}>
                            {subtaskButtonLabel(body.tasks.length)}
                        </button>
                    </div>
                </div>
                {showAutopilot && <AutopilotCard />}
                {showApi && <ApiRequest draft={draft} project={project} onKeyChange={(keyOverride) => patchDraft({ keyOverride })} />}
                {problems.length > 0 && (
                    <ul className="problem-list muted small">
                        {problems.map((problem) => <li key={problem}>{problem}</li>)}
                    </ul>
                )}
                <ErrorNote message={error} />
            </section>
        </div>
    );
}
