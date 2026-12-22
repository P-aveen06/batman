import { isProjectOn } from "./projects-model.js";
import { REAL_RUN_PROJECTS, RUN_STARTED_AT } from "./run-config.js";

const RANKS = { main: 0, on: 1, off: 2 };

// "main" is a project of the real run, "on" any other project that is on, "off" one that is switched off.
// Before the real run starts its projects count as main even while they are off.
export function projectStanding(project) {
    const isMain = REAL_RUN_PROJECTS.includes(project.id);
    if (isMain && (isProjectOn(project) || !RUN_STARTED_AT)) return "main";
    return isProjectOn(project) ? "on" : "off";
}

// Real-run projects first, then the others that are on, then the ones that are off. The order inside each group stays.
export function sortProjects(projects) {
    return [...(projects ?? [])].sort((a, b) => RANKS[projectStanding(a)] - RANKS[projectStanding(b)]);
}
