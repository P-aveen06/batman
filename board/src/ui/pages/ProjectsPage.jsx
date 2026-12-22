import { useMemo } from "react";
import { getModules, getProjects, getTasks } from "../api.js";
import { ErrorNote } from "../components/ErrorNote.jsx";
import { NeedsYouList } from "../components/NeedsYouList.jsx";
import { ProjectCard } from "../components/ProjectCard.jsx";
import { sortProjects } from "../project-standing.js";
import { needsYouItems } from "../projects-model.js";
import { usePoll } from "../use-poll.js";
import "../styles/projects.css";

async function loadModules(projects) {
    const lists = await Promise.all(projects.map((project) => getModules(project.id)));
    return lists.flat();
}

export default function ProjectsPage() {
    const projects = usePoll(getProjects, { intervalMs: 30000 });
    const tasks = usePoll(getTasks, { intervalMs: 15000 });
    const projectIds = (projects.data ?? []).map((project) => project.id).join(",");
    const modules = usePoll(
        () => loadModules(projects.data ?? []),
        { intervalMs: 30000, deps: [projectIds], isPaused: projectIds === "" },
    );
    const items = useMemo(
        () => needsYouItems(tasks.data, modules.data ?? [], projects.data ?? []),
        [tasks.data, modules.data, projects.data],
    );

    if (projects.isLoading) return <p className="page muted">Loading…</p>;
    if (projects.error && !projects.data) {
        return <div className="page"><ErrorNote message={projects.error} /></div>;
    }
    const list = sortProjects(projects.data);
    return (
        <div className="page projects-page">
            <h1 className="page-title">All projects</h1>
            <ErrorNote message={tasks.error} />
            <NeedsYouList items={items} />
            <section aria-labelledby="projects-heading" className="stack">
                <div className="section-head">
                    <h2 id="projects-heading">Projects</h2>
                    <p className="muted">Switch a project off and no new subtask starts there. Work already started is finished first.</p>
                </div>
                {list.length === 0 && <p className="muted">No projects yet.</p>}
                <div className="project-grid">
                    {list.map((project) => (
                        <ProjectCard key={project.id} project={project} onChanged={projects.reload} />
                    ))}
                </div>
            </section>
        </div>
    );
}
