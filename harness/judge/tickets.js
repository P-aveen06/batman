import { createDemoRepo } from "./demo-repo.js";
import { repoOf } from "./settings.js";

const page = (title, description, ...criteria) => ({ title, description, type: "feature", acceptance_criteria: criteria });

export const DEMO_PROJECT = Object.freeze({
    id: "corner-cafe", name: "Corner Café (simulated)",
    description: "Turn on Project and Autopilot below, then open it and watch the tickets move.",
});

export const DEMO_MODULES = Object.freeze([
    {
        key: "visitor-pages", title: "Visitor pages", goal: "What a guest looks for before coming in.",
        tasks: [
            page("Add an opening hours page", "Open Monday to Saturday from 8 to 18. Closed on Sunday.", "The page shows the opening hours"),
            page("Add a menu page", "Filter coffee, masala chai, banana bread and toast.", "The page lists the four items"),
            page("Add a contact page", "Call the café or walk in. There is no online form.", "The page says how to reach the café"),
        ],
    },
    {
        key: "events", title: "Events", goal: "What is on at the café this month.",
        tasks: [
            page("Add a live music page", "Live music every Friday at 19:00.", "The page shows the day and the time"),
            page("Add a table booking page", "Tables for six or more are booked by phone.", "The page explains how to book"),
            page("Add a loyalty card page", "The tenth coffee is free.", "The page explains the card"),
        ],
    },
]);

async function send(boardUrl, method, path, body) {
    const response = await fetch(`${boardUrl}/api${path}`, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`The board refused ${path} (${response.status})`);
    return response.json();
}

// The repo comes first: the harness only takes tickets of a project whose repo exists.
export async function addProject({ boardUrl, dir }, { id, name, description }) {
    await createDemoRepo(dir, id);
    return send(boardUrl, "POST", "/projects", { id, name, description, repo: repoOf(id), sonar_project_key: id });
}

// Project and Autopilot both start off, so nothing moves before the judge turns them on. The board keeps a project or
// module that it already has, so a second start changes nothing.
export async function loadDemo(target) {
    await addProject(target, DEMO_PROJECT);
    for (const module of DEMO_MODULES) {
        await send(target.boardUrl, "POST", `/projects/${DEMO_PROJECT.id}/modules`, { ...module, autopilot: false });
    }
}

export function projectFromName(name) {
    const title = typeof name === "string" ? name.replace(/\s+/gu, " ").trim().slice(0, 60) : "";
    const id = (title.toLowerCase().match(/[a-z0-9]+/gu) ?? []).join("-").slice(0, 40);
    if (!id) throw new RangeError("Give the project a name with letters or digits.");
    return { id, name: `${title} (simulated)`, description: "Added by you. Its repo is a copy of the small demo app." };
}
