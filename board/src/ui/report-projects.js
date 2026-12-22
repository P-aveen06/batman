import { REAL_RUN_PROJECTS } from "./run-config.js";

export const isSeriesProject = (id) => REAL_RUN_PROJECTS.includes(id);

// The projects of the real run in their fixed order, then the others. A project keeps its place, and so its colour.
export function orderedIds(ids) {
    const rank = (id) => (isSeriesProject(id) ? REAL_RUN_PROJECTS.indexOf(id) : REAL_RUN_PROJECTS.length);
    return [...ids].sort((a, b) => rank(a) - rank(b));
}

// The colour number of a project in the chart. Projects outside the real run take their place in the list.
export const toneOf = (id, index) => (isSeriesProject(id) ? REAL_RUN_PROJECTS.indexOf(id) : index);
