import { projectStanding } from "../project-standing.js";

// A project's name, with an Off label when the project is switched off.
export function ProjectName({ project }) {
    if (projectStanding(project) !== "off") return project.name;
    return (
        <>
            {project.name} <span className="off-label">Off</span>
        </>
    );
}
