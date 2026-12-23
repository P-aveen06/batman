import { useEffect, useId, useRef, useState } from "react";
import { projectStanding, sortProjects } from "../project-standing.js";
import { href } from "../router.js";
import { ProjectName } from "./ProjectName.jsx";

const PROJECT_PAGES = new Set(["modules", "board"]);

function isCurrentProject(route, id) {
    return route.name === "modules" && route.params.project === id;
}

function Chevron() {
    return (
        <svg className="nav-join-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
    );
}

// "All projects" with a chevron that opens the list of projects.
export function ProjectMenu({ projects, route }) {
    const [isOpen, setOpen] = useState(false);
    const [seenRoute, setSeenRoute] = useState(route);
    const rootRef = useRef(null);
    const buttonRef = useRef(null);
    const panelId = useId();
    const list = sortProjects(projects);
    const hasProjects = list.length > 0;
    const open = isOpen && hasProjects;
    const onProjectPage = PROJECT_PAGES.has(route.name) && route.params.project !== undefined;

    if (route !== seenRoute) {
        setSeenRoute(route);
        setOpen(false);
    }

    useEffect(() => {
        if (!open) return undefined;
        const root = rootRef.current;
        function closeOnOutside(event) {
            if (!root?.contains(event.target)) setOpen(false);
        }
        function closeOnEscape(event) {
            if (event.key !== "Escape") return;
            setOpen(false);
            buttonRef.current?.focus();
        }
        function closeOnFocusOut(event) {
            // Safari does not focus links on click, so a null relatedTarget is not focus leaving the menu.
            if (event.relatedTarget === null) return;
            if (!root?.contains(event.relatedTarget)) setOpen(false);
        }
        document.addEventListener("mousedown", closeOnOutside);
        document.addEventListener("touchstart", closeOnOutside);
        root?.addEventListener("keydown", closeOnEscape);
        root?.addEventListener("focusout", closeOnFocusOut);
        return () => {
            document.removeEventListener("mousedown", closeOnOutside);
            document.removeEventListener("touchstart", closeOnOutside);
            root?.removeEventListener("keydown", closeOnEscape);
            root?.removeEventListener("focusout", closeOnFocusOut);
        };
    }, [open]);

    function closeToButton() {
        setOpen(false);
        buttonRef.current?.focus();
    }

    return (
        <div className="project-menu" ref={rootRef}>
            <div className="nav-join">
                <a
                    className="nav-join-link"
                    href={href("projects")}
                    aria-current={route.name === "projects" ? "page" : undefined}
                >
                    All projects
                </a>
                <button
                    ref={buttonRef}
                    type="button"
                    className={onProjectPage ? "nav-join-toggle is-current" : "nav-join-toggle"}
                    aria-label="Projects"
                    aria-expanded={open}
                    aria-controls={open ? panelId : undefined}
                    disabled={!hasProjects}
                    onClick={() => setOpen((value) => !value)}
                >
                    <Chevron />
                </button>
            </div>
            {open && (
                <ul id={panelId} className="menu">
                    {list.map((project) => (
                        <li key={project.id}>
                            <a
                                href={href("modules", { project: project.id })}
                                aria-current={isCurrentProject(route, project.id) ? "page" : undefined}
                                className={`nav-project is-${projectStanding(project)}`}
                                onClick={closeToButton}
                            >
                                <ProjectName project={project} />
                            </a>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
