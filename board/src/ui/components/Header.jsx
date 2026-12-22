import { href } from "../router.js";
import { ProjectMenu } from "./ProjectMenu.jsx";

function Logo() {
    return (
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
            <rect width="28" height="28" rx="4" fill="#ff5a1f" />
            <path d="M10 7.5h4.6a3.1 3.1 0 0 1 0 6.2H10zM10 13.7h5.2a3.4 3.4 0 0 1 0 6.8H10z"
                fill="none" stroke="#161614" strokeWidth="2.4" strokeLinejoin="round" />
        </svg>
    );
}

function isCurrent(route, name) {
    return route.name === name;
}

function NavLink({ route, name, children }) {
    const current = isCurrent(route, name);
    return (
        <a href={href(name)} aria-current={current ? "page" : undefined}>{children}</a>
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
                <ProjectMenu projects={projects} route={route} />
                <NavLink route={route} name="report">Morning report</NavLink>
                <NavLink route={route} name="runLog">Run log</NavLink>
            </nav>
            <div className="header-actions">
                <UsageText usage={usage} />
                <a className="btn-primary header-new" href={href("newModule")}>New module</a>
            </div>
        </header>
    );
}
