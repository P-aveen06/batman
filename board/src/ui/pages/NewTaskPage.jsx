import { useId, useState } from "react";
import { createTask, getProjects } from "../api.js";
import { AutopilotCard } from "../components/AutopilotCard.jsx";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { SubtaskEditor } from "../components/SubtaskEditor.jsx";
import { Switch } from "../components/Switch.jsx";
import { navigate } from "../router.js";
import { buildTaskBody, emptySubtask, taskProblems } from "../module-draft.js";
import { usePoll } from "../use-poll.js";
import "../styles/new-module.css";

export default function NewTaskPage({ params }) {
    const id = useId();
    const projectsPoll = usePoll(getProjects, { intervalMs: 30000 });
    const projects = projectsPoll.data ?? [];
    const [picked, setPicked] = useState(null);
    const [subtask, setSubtask] = useState(() => emptySubtask());
    const [autopilot, setAutopilot] = useState(true);
    const [showAutopilot, setShowAutopilot] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);

    const project = picked ?? params?.project ?? projects[0]?.id ?? null;
    const problems = taskProblems(project, subtask);

    function patch(changes) {
        setSubtask((previous) => ({ ...previous, ...changes }));
    }

    async function submit(event) {
        event.preventDefault();
        if (problems.length) return;
        setSaving(true);
        setError(null);
        try {
            await createTask(buildTaskBody(project, subtask, autopilot));
            navigate("modules", { project });
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="page new-module">
            <form className="new-task-form" onSubmit={submit} aria-labelledby={`${id}-heading`}>
                <div className="module-head">
                    <h1 id={`${id}-heading`} className="page-title">New subtask</h1>
                    <div className="pill-group" role="group" aria-label="Project">
                        {projects.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className="pill"
                                aria-pressed={item.id === project}
                                onClick={() => setPicked(item.id)}
                            >
                                {item.name}
                            </button>
                        ))}
                    </div>
                    <ErrorNote message={projectsPoll.error} />
                    <div className="field">
                        <label htmlFor={`${id}-title`}>Title</label>
                        <input
                            id={`${id}-title`}
                            className="input"
                            value={subtask.title}
                            placeholder="What should be built?"
                            onChange={(event) => patch({ title: event.target.value })}
                        />
                    </div>
                </div>

                <section className="card task-form-card">
                    <SubtaskEditor subtask={subtask} heading="Subtask details" onChange={patch} />
                </section>

                <section className="submit-bar" aria-label="Autopilot and submit">
                    <div className="submit-bar-row">
                        <Switch
                            checked={autopilot}
                            onChange={setAutopilot}
                            label={(
                                <span>
                                    <strong>Autopilot is {autopilot ? "on" : "off"}.</strong>{" "}
                                    {autopilot ? "This subtask runs without you." : "You move it to its next stage yourself."}
                                </span>
                            )}
                        />
                        <button type="button" className="btn-link" aria-expanded={showAutopilot} onClick={() => setShowAutopilot(!showAutopilot)}>
                            What Autopilot does
                        </button>
                        <div className="submit-buttons">
                            <button type="submit" className="btn-primary" disabled={saving || problems.length > 0}>
                                Add subtask
                            </button>
                        </div>
                    </div>
                    {showAutopilot && <AutopilotCard />}
                    {problems.length > 0 && (
                        <ul className="problem-list muted small">
                            {problems.map((problem) => <li key={problem}>{problem}</li>)}
                        </ul>
                    )}
                    <ErrorNote message={error} />
                </section>
            </form>
        </div>
    );
}
