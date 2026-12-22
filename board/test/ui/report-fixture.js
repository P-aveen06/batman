export const START = "2026-12-22T22:00:00.000Z";
export const NOW = "2026-12-23T05:00:00.000Z";
const MINUTE = 60000;
export const at = (minutes) => new Date(Date.parse(START) + minutes * MINUTE).toISOString();

function row(id, project, outcome, { attempt = 1, minutes = 7, title = `Card ${id}` } = {}) {
    return {
        task_id: id, title, module_title: "Module one", project_id: project, started_at: at(0), ended_at: at(minutes),
        played_ms: minutes * MINUTE, unplugged_ms: 0, attempt, outcome,
    };
}

const event = (id, project, outcome, minutes) => ({ task_id: id, title: `Card ${id}`, project_id: project, outcome, at: at(minutes) });

function session(id, project, from, to, more = {}) {
    return {
        session_id: id, task_id: "a", task_title: "Card a", project_id: project, attempt: 1, purpose: "write", model: null,
        started_at: at(from), ended_at: at(to), result: "completed", tokens: { input: 1000, cached: 0, output: 500, reasoning: 0 },
        estimated_usd: null, actions: null, files_changed: null, summary: null, ...more,
    };
}

const projectRow = (id, name, played, average) => ({
    id, name, state: "running", state_changed_at: null, played_ms: played * MINUTE, merged: 0, average_ms: average, first_try: 0, building: false,
});

// Six hours: two merged cards on Shelf, one after a second try on Desk, one that needs you, and two stops.
export function reportLog(changes = {}) {
    return {
        now: NOW,
        from: START,
        started_at: at(0),
        totals: { played_ms: 300 * MINUTE, unplugged_ms: 40 * MINUTE, stops: 2, longest: null, merged: 3, needs_you: 1 },
        timeline: [
            { kind: "work", started_at: at(0), ended_at: at(60), played_ms: 60 * MINUTE, tasks: [event("a", "shelf", "merged", 20), event("b", "desk", "merged", 50)], current: null },
            { kind: "pause", code: "offline", started_at: at(60), ended_at: at(70), during: { task_id: "c", title: "Card c", project_id: "shelf" } },
            { kind: "work", started_at: at(70), ended_at: at(120), played_ms: 50 * MINUTE, tasks: [event("c", "shelf", "merged", 110)], current: null },
            { kind: "pause", code: "usage_limit", started_at: at(120), ended_at: at(150), during: null },
            { kind: "work", started_at: at(150), ended_at: at(360), played_ms: 190 * MINUTE, tasks: [event("d", "shelf", "needs_you", 200)], current: null },
        ],
        projects: [projectRow("desk", "Desk", 100, 25 * MINUTE), projectRow("shelf", "Shelf", 200, 7 * MINUTE), projectRow("old", "Old app", 0, null)],
        tasks: [
            row("a", "shelf", "merged"), row("b", "desk", "merged", { attempt: 2, minutes: 25 }), row("c", "shelf", "merged", { minutes: 12 }),
            row("d", "shelf", "needs_you", { attempt: 3 }),
        ],
        sessions: [
            session("s1", "shelf", 5, 15), session("s2", "desk", 30, 32, { purpose: "fix" }), session("s3", "shelf", 55, 60, { result: "interrupted", tokens: null }),
        ],
        ...changes,
    };
}

const coverage = (status) => [{ metric: "new_coverage", actual: status === "failed" ? "74.1" : "91.0", threshold: "80", ok: status !== "failed" }];

const project = (id, name, status) => ({
    id, name, repo: `owner/${id}`, state: "running", state_changed_at: null, description: "",
    counts: { modules: 1, modules_done: 0, tasks: 10, merged: 2, todo: 7, active: 0, needs_you: 1, open: 8, autopilot: 8 },
    gates: { integration: status ? { status, checked_at: at(100), conditions: coverage(status) } : null, main: null },
});

export const reportProjects = [project("shelf", "Shelf", "passed"), project("desk", "Desk", "failed"), project("old", "Old app", null)];

export function needsYouDetail(id, subtasks, changes = {}) {
    return {
        task: {
            id, title: `Card ${id}`, project_id: "shelf", column: "build", run_status: "needs_you", attempt: 3, retry_limit: 3,
            blocker: { code: "retry_limit", detail: `Reason of ${id}.` }, ...changes,
        },
        project: { id: "shelf", name: "Shelf" }, module: { title: "Module one" }, blocks: { subtasks, modules: [] }, spans: [], sessions: [],
    };
}
