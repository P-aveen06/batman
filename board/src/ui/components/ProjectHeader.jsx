import { href } from "../router.js";
import { Chip } from "./Chip.jsx";
import { ErrorNote } from "./ErrorNote.jsx";
import { ProjectAutopilot } from "./ProjectAutopilot.jsx";

const repoPattern = /^[\w.-]+\/[\w.-]+$/;

function repoUrl(repo) {
    return repoPattern.test(repo ?? "") ? `https://github.com/${repo}` : null;
}

function ViewTab({ view, current, label, project }) {
    const isCurrent = view === current;
    return (
        <a href={href(view, { project })} aria-current={isCurrent ? "page" : undefined}>
            {label}
        </a>
    );
}

export function ProjectHeader({ project, view, onChanged }) {
    const running = project.state === "running";
    const url = repoUrl(project.repo);
    return (
        <header className="project-header">
            <div className="project-title-row">
                <h1 className="project-name">{project.name}</h1>
                <Chip kind={running ? "run" : "wait"}>{running ? "Running" : "Off"}</Chip>
                {url && (
                    <a className="project-repo" href={url} target="_blank" rel="noopener noreferrer">
                        {project.repo}
                        <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                )}
                <ProjectAutopilot project={project} onChanged={onChanged} />
            </div>
            <nav className="tabs project-tabs" aria-label="Project views">
                <ViewTab view="modules" current={view} label="Modules" project={project.id} />
                <ViewTab view="board" current={view} label="Board" project={project.id} />
            </nav>
        </header>
    );
}

export function ProjectMissing({ projects }) {
    if (projects.error) return <ErrorNote message={projects.error} />;
    if (projects.isLoading) return <p>Loading…</p>;
    return <p>No project has this id.</p>;
}
