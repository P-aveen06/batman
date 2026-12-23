import { describe, expect, it } from "vitest";
import { statusView } from "../../src/ui/status-view.js";

const now = new Date(2026, 11, 22, 12, 0);
const iso = (hour, minute = 0) => new Date(2026, 11, 22, hour, minute).toISOString();
const base = {
    harness: { state: "idle" },
    working: null,
    next: null,
    waiting_todo: 0,
    needs_you: 0,
    last_merged_at: null,
    usage: { day: "2026-12-22", used: 7, limit: 50 },
};

describe("statusView", () => {
    it("is null before the first answer", () => {
        expect(statusView(null, now)).toBeNull();
    });

    it("says the harness has not connected yet", () => {
        expect(statusView({ ...base, harness: { state: "unknown" } }, now).title).toBe("The harness hasn't connected yet");
    });

    it("shows working with the stage and time and Tirion, without the next subtask", () => {
        const view = statusView({
            ...base,
            working: {
                task_id: "t", title: "First subtask", project_id: "shelf", project_name: "Alpha Shop",
                module_title: "Module three", column: "build", stage_entered_at: iso(11, 53), tirion: true,
            },
            next: { task_id: "n", title: "Second subtask", project_id: "chair", project_name: "Gamma Clinic", module_title: null },
        }, now);
        expect(view).toEqual({
            tone: "working",
            eyebrow: "Working",
            title: "First subtask",
            body: "Alpha Shop, Module three. In Build for 7 min. Tirion is writing the code.",
            aside: null,
        });
    });

    it("leaves out Tirion and the stage time when they are not recorded", () => {
        const view = statusView({
            ...base,
            working: {
                task_id: "t", title: "Task", project_id: "shelf", project_name: "Alpha Shop",
                module_title: null, column: "validation", stage_entered_at: null, tirion: false,
            },
        }, now);
        expect(view.body).toBe("Alpha Shop. In Code Validation.");
        expect(view.aside).toBeNull();
    });

    it("shows the wait with its time, or the wait name without one", () => {
        expect(statusView({ ...base, harness: { state: "waiting", code: "usage_limit", resume_at: iso(15, 10) } }, now)).toMatchObject({
            tone: "waiting", eyebrow: "Waiting for the usage limit", title: "Tries again at 15:10", aside: "No action needed",
        });
        expect(statusView({ ...base, harness: { state: "waiting", code: "network", resume_at: null } }, now)).toMatchObject({
            eyebrow: "Connection lost", title: "connection lost",
        });
        expect(statusView({ ...base, harness: { state: "waiting", code: "service_down", resume_at: null } }, now).eyebrow).toBe("A service was down");
        expect(statusView({ ...base, harness: { state: "waiting", code: "weird", resume_at: null } }, now)).toMatchObject({
            eyebrow: "Waiting", title: "Waiting for the harness", body: "Finished steps are kept.",
        });
    });

    it("shows offline since the last call, or without the time", () => {
        expect(statusView({ ...base, harness: { state: "offline", since: iso(10, 45) } }, now)).toMatchObject({
            tone: "offline",
            title: "No sign of the harness since 10:45",
            body: "Finished steps are kept. It continues from the last one when it's back.",
            aside: "Check that the machine running it is on",
        });
        expect(statusView({ ...base, harness: { state: "offline", since: null } }, now).title).toBe("No sign of the harness");
    });

    it("says the daily run limit is reached", () => {
        expect(statusView({ ...base, usage: { day: "d", used: 50, limit: 50 }, waiting_todo: 2 }, now)).toMatchObject({
            title: "Daily run limit reached",
        });
    });

    it("says what is ready next when something waits", () => {
        const ready = statusView({
            ...base,
            waiting_todo: 2,
            next: { title: "Second subtask", project_name: "Gamma Clinic", module_title: "Module two" },
        }, now);
        expect(ready).toMatchObject({ title: "Ready, next subtask starts shortly", body: "Second subtask, on Gamma Clinic." });
        expect(statusView({ ...base, waiting_todo: 1, next: null }, now)).toMatchObject({
            title: "Nothing is running", body: "1 subtask waiting in To Do.",
        });
    });

    it("says nothing is left when To Do is empty, with the last merge", () => {
        const view = statusView({ ...base, last_merged_at: iso(8, 30) }, now);
        expect(view).toMatchObject({ eyebrow: "All caught up", title: "Nothing left to do", aside: "Last merged at 08:30" });
        expect(statusView(base, now).aside).toBeNull();
    });

    it("shows the weekday with the last merge when it was the day before now", () => {
        const view = statusView({ ...base, last_merged_at: new Date(2026, 11, 21, 8, 30).toISOString() }, now);
        expect(view).toMatchObject({ eyebrow: "All caught up", aside: "Last merged at Mon 08:30" });
    });

    it("never says nothing is left while a next subtask exists", () => {
        const view = statusView({
            ...base,
            next: { title: "Only one", project_name: "Gamma Clinic", module_title: null },
        }, now);
        expect(view.title).toBe("Ready, next subtask starts shortly");
        expect(view.eyebrow).toBe("Idle");
    });

    it("says every project is off when all are switched off and nothing runs", () => {
        const projects = [{ id: "a", state: "paused" }, { id: "b", state: "paused" }];
        expect(statusView({ ...base, waiting_todo: 3 }, now, projects)).toEqual({
            tone: "idle",
            eyebrow: "Switched off",
            title: "Every project is off",
            body: "Nothing starts until you switch a project on.",
            aside: null,
        });
    });

    it("does not say every project is off when one is on, the list is empty or missing", () => {
        const one = [{ id: "a", state: "running" }, { id: "b", state: "paused" }];
        expect(statusView({ ...base, waiting_todo: 1, next: null }, now, one).title).toBe("Nothing is running");
        expect(statusView(base, now, []).title).toBe("Nothing left to do");
        expect(statusView(base, now).title).toBe("Nothing left to do");
    });
});
