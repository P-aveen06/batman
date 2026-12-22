import { useId, useState } from "react";
import { updateTask } from "../api.js";
import { SUBTASK_TYPES, cleanList } from "../module-draft.js";
import { CriteriaList } from "./CriteriaList.jsx";
import { ErrorNote } from "./ErrorNote.jsx";
import { Switch } from "./Switch.jsx";

function EditForm({ task, onDone }) {
    const id = useId();
    // Copied from the task once, when the form opens. Later polls never overwrite what is typed.
    const [title, setTitle] = useState(task.title ?? "");
    const [description, setDescription] = useState(task.description ?? "");
    const [type, setType] = useState(task.type ?? "feature");
    const [criteria, setCriteria] = useState((task.acceptance_criteria ?? []).map((item) => item.text));
    const [outOfScope, setOutOfScope] = useState(task.out_of_scope ?? "");
    const [autopilot, setAutopilot] = useState(Boolean(task.autopilot));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const missingTitle = !title.trim();

    async function save(event) {
        event.preventDefault();
        if (missingTitle) return;
        setSaving(true);
        setError(null);
        try {
            await updateTask(task.id, {
                title: title.trim(),
                description,
                type,
                acceptance_criteria: cleanList(criteria),
                out_of_scope: outOfScope.trim(),
                autopilot,
            });
            onDone(true);
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <form className="task-edit" onSubmit={save} aria-labelledby={`${id}-heading`}>
            <h3 id={`${id}-heading`} className="section-title">Edit</h3>
            <div className="field">
                <label htmlFor={`${id}-title`}>Title</label>
                <input id={`${id}-title`} className="input" value={title} onChange={(event) => setTitle(event.target.value)} />
            </div>
            <div className="field">
                <label htmlFor={`${id}-description`}>Description</label>
                <textarea id={`${id}-description`} rows={3} value={description} onChange={(event) => setDescription(event.target.value)} />
            </div>
            <div className="type-choices" role="group" aria-label="Type">
                {SUBTASK_TYPES.map((option) => (
                    <button key={option.value} type="button" className="type-choice" aria-pressed={type === option.value} onClick={() => setType(option.value)}>
                        {option.label}
                    </button>
                ))}
            </div>
            <CriteriaList label="Done when" items={criteria} onChange={setCriteria} />
            <div className="field">
                <label htmlFor={`${id}-leave`}>Leave alone (optional)</label>
                <input id={`${id}-leave`} className="input" value={outOfScope} onChange={(event) => setOutOfScope(event.target.value)} />
            </div>
            <Switch checked={autopilot} onChange={setAutopilot} label="Autopilot" disabled={saving} />
            {missingTitle && <p className="muted small">Enter a title to save.</p>}
            <div className="row">
                <button type="submit" className="btn-primary" disabled={saving || missingTitle}>Save changes</button>
                <button type="button" className="btn-secondary" onClick={() => onDone(false)} disabled={saving}>Cancel</button>
            </div>
            <ErrorNote message={error} />
        </form>
    );
}

// "What was asked": the text a person wrote, with Edit. The form is mounted only while editing.
export function AskedPanel({ task, editing, onEditing, onSaved }) {
    const id = useId();
    const criteria = task.acceptance_criteria ?? [];
    if (editing) {
        return (
            <section className="card" aria-labelledby={`${id}-heading`}>
                <h2 id={`${id}-heading`} className="section-title">What was asked</h2>
                <EditForm
                    task={task}
                    onDone={(saved) => {
                        onEditing(false);
                        if (saved) onSaved();
                    }}
                />
            </section>
        );
    }
    return (
        <section className="card" aria-labelledby={`${id}-heading`}>
            <div className="section-head">
                <h2 id={`${id}-heading`} className="section-title">What was asked</h2>
                <button type="button" className="btn-secondary" onClick={() => onEditing(true)}>Edit</button>
            </div>
            {task.description ? <p className="asked-description">{task.description}</p> : null}
            {criteria.length > 0 ? (
                <ul className="asked-list">
                    {criteria.map((item) => <li key={item.id ?? item.text}>{item.text}</li>)}
                </ul>
            ) : <p className="muted">No criteria yet.</p>}
            {task.out_of_scope ? <p className="small muted">Leave alone: {task.out_of_scope}</p> : null}
        </section>
    );
}

function checkText(value) {
    return typeof value === "string" ? value : JSON.stringify(value);
}

function PlannerCheck({ check }) {
    if (typeof check === "string") return <li>{check}</li>;
    if (!check || typeof check !== "object") return null;
    const label = [check.id, check.title].filter((part) => typeof part === "string" && part).join(": ");
    const detail = check.description ?? check.text;
    return (
        <li>
            <strong>{label || "Check"}</strong>
            {typeof check.type === "string" && check.type ? <span className="muted"> ({check.type})</span> : null}
            {detail != null && <p>{checkText(detail)}</p>}
            {check.expected != null && <p className="muted">Expected: {checkText(check.expected)}</p>}
        </li>
    );
}

// The checks the Planner wrote. Shown only when there are some.
export function PlannerChecks({ checks }) {
    const id = useId();
    if (!Array.isArray(checks) || checks.length === 0) return null;
    return (
        <section className="card" aria-labelledby={`${id}-heading`}>
            <h2 id={`${id}-heading`} className="section-title">Checks the Planner wrote</h2>
            <ul className="planner-checks">
                {checks.map((check, index) => <PlannerCheck key={index} check={check} />)}
            </ul>
        </section>
    );
}
