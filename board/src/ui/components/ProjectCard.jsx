import { useState } from "react";
import { updateProject } from "../api.js";
import { projectStanding } from "../project-standing.js";
import { href } from "../router.js";
import { isProjectOn, moduleSegments, projectStateLine } from "../projects-model.js";
import { Chip } from "./Chip.jsx";
import { ErrorNote } from "./ErrorNote.jsx";
import { ProgressBar } from "./ProgressBar.jsx";
import { ProjectAutopilot } from "./ProjectAutopilot.jsx";
import { Switch } from "./Switch.jsx";

function ModuleSummary({ counts }) {
    if (counts.modules === 0) return <p className="muted">No modules yet.</p>;
    return (
        <>
            <div className="project-counts">
                <span className="project-count-main">{counts.modules_done} of {counts.modules} modules done</span>
                <span className="muted">{counts.merged} of {counts.tasks} subtasks merged</span>
            </div>
            <ProgressBar segments={moduleSegments({ counts })} />
        </>
    );
}

function StandingLabel({ standing }) {
    if (standing === "main") return <Chip kind="run">Real run</Chip>;
    return standing === "off" ? <span className="off-label">Off</span> : null;
}

export function ProjectCard({ project, onChanged }) {
    const [isSaving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const on = isProjectOn(project);
    const standing = projectStanding(project);

    const toggle = async (checked) => {
        setSaving(true);
        setError(null);
        try {
            await updateProject(project.id, { state: checked ? "running" : "paused" });
            onChanged();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <article className={`card project-card is-${standing}`} aria-labelledby={`project-${project.id}`}>
            <div className="project-card-title">
                <div className="project-card-name">
                    <h2 id={`project-${project.id}`}>{project.name}</h2>
                    <StandingLabel standing={standing} />
                </div>
                <a className="project-repo" href={`https://github.com/${project.repo}`} target="_blank" rel="noopener noreferrer">
                    {project.repo}
                    <span className="sr-only"> (opens in a new tab)</span>
                </a>
            </div>
            {project.description && <p className="muted project-description">{project.description}</p>}
            <div className="project-card-controls">
                <Switch
                    checked={on}
                    onChange={toggle}
                    label={on ? "Project on" : "Project off"}
                    ariaLabel={`${project.name} is ${on ? "on" : "off"}`}
                    disabled={isSaving}
                />
                <ProjectAutopilot project={project} onChanged={onChanged} />
            </div>
            <ModuleSummary counts={project.counts} />
            <ErrorNote message={error} />
            <div className="project-card-foot">
                <span>{projectStateLine(project)}</span>
                <a className="project-open" href={href("modules", { project: project.id })}>Open</a>
            </div>
        </article>
    );
}
