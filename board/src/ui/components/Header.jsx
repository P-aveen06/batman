import { projectStanding, sortProjects } from "../project-standing.js";
import { href } from "../router.js";
import { ProjectName } from "./ProjectName.jsx";

function Logo() {
    return (
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
            <rect width="28" height="28" rx="7" fill="#f97316" />
            <path d="M10 7.5h4.6a3.1 3.1 0 0 1 0 6.2H10zM10 13.7h5.2a3.4 3.4 0 0 1 0 6.8H10z"
                fill="none" stroke="#1c1917" strokeWidth="2.4" strokeLinejoin="round" />
        </svg>
    );
}

function isCurrent(route, name, params = {}) {
    return route.name === name && (params.project === undefined || route.params.project === params.project);
}

function NavLink({ route, name, params, className, children }) {
    const current = isCurrent(route, name, params);
    return (
        <a href={href(name, params)} className={className} aria-current={current ? "page" : undefined}>{children}</a>
    );
}

function UsageText({ usage }) {
    if (!usage || typeof usage.used !== "number" || typeof usage.limit !== "number") return null;
    return (
        <p className="header-usage">
            <strong>{usage.used} of {usage.limit}</strong> runs used today
        </p>
    );
}

export function Header({ projects, route, usage }) {
    return (
        <header className="app-header">
            <div className="header-brand">
                <a className="brand" href={href("projects")}>
                    <Logo />
                    <span className="brand-name">Batman</span>
                </a>
            </div>
            <nav className="header-nav" aria-label="Main">
                <NavLink route={route} name="projects">All projects</NavLink>
                {sortProjects(projects).map((project) => (
                    <NavLink
                        key={project.id} route={route} name="modules" params={{ project: project.id }}
                        className={`nav-project is-${projectStanding(project)}`}
                    >
                        <ProjectName project={project} />
                    </NavLink>
                ))}
                <NavLink route={route} name="runLog">Run log</NavLink>
            </nav>
            <div className="header-actions">
                <UsageText usage={usage} />
                <a className="btn-primary header-new" href={href("newModule")}>New module</a>
            </div>
        </header>
    );
}
