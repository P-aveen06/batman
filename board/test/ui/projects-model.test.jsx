import { describe, expect, it } from "vitest";
import {
    isProjectOn, moduleSegments, needsYouItems, projectStateLine,
} from "../../src/ui/projects-model.js";

const counts = { modules: 4, modules_done: 1, tasks: 10, merged: 3, todo: 5, active: 0, needs_you: 0 };
const project = (overrides = {}) => ({ id: "shelf", name: "Alpha Shop", state: "running", counts, ...overrides });

describe("projects model", () => {
    it("says what a project is doing", () => {
        expect(projectStateLine(project({ counts: { ...counts, active: 1, needs_you: 1 } }))).toBe("1 in progress, 1 subtask needs you");
        expect(projectStateLine(project({ counts: { ...counts, active: 3 } }))).toBe("3 in progress");
        expect(projectStateLine(project({ counts: { ...counts, needs_you: 2 } }))).toBe("On, 5 subtasks in To Do, 2 subtasks need you");
        expect(projectStateLine(project({ counts: { ...counts, todo: 1, needs_you: 0 } }))).toBe("On, 1 subtask in To Do");
        expect(projectStateLine(project({ counts: { ...counts, todo: 0 } }))).toBe("On, nothing in To Do");
        expect(projectStateLine(project({ state: "paused", counts: { ...counts, todo: 31 } }))).toBe("Off, 31 subtasks in To Do");
        expect(projectStateLine(project({ state: "paused", counts: { ...counts, todo: 1, needs_you: 1 } })))
            .toBe("Off, 1 subtask in To Do, 1 subtask needs you");
    });

    it("marks done modules first in the progress bar", () => {
        expect(moduleSegments(project())).toEqual(["ok", "wait", "wait", "wait"]);
        expect(moduleSegments(project({ counts: { ...counts, modules: 0, modules_done: 0 } }))).toEqual([]);
    });

    it("reads the project switch", () => {
        expect(isProjectOn(project())).toBe(true);
        expect(isProjectOn(project({ state: "paused" }))).toBe(false);
    });

    it("lists needs-you subtasks with their module place and action", () => {
        const lists = {
            todo: [],
            build: [
                { id: "t1", run_status: "needs_you", project_id: "shelf", module_id: "m1", module_position: 3, blocker: { code: "question" } },
                { id: "t2", run_status: "running", project_id: "shelf" },
            ],
            validation: [{ id: "t3", run_status: "needs_you", project_id: "shelf", module_id: null, blocker: { code: "retry_limit" }, retry_limit: 3, column: "validation" }],
        };
        const modules = [{ id: "m1", title: "Module one", total: 4 }];
        const projects = [{ id: "shelf", name: "Alpha Shop" }];
        expect(needsYouItems(lists, modules, projects)).toEqual([
            {
                id: "t1",
                title: "Batman needs one more detail to plan this",
                why: "No reason was recorded.",
                place: "Alpha Shop, Module one, subtask 3 of 4",
                action: "Answer",
            },
            {
                id: "t3",
                title: "Still failing after 3 tries",
                why: "No reason was recorded.",
                place: "Alpha Shop",
                action: "See what to do",
            },
        ]);
    });

    it("falls back to the project id when the project is not loaded", () => {
        const items = needsYouItems({ build: [{ id: "t", run_status: "needs_you", project_id: "x" }] }, undefined, undefined);
        expect(items[0].place).toBe("x");
        expect(needsYouItems(undefined, undefined, undefined)).toEqual([]);
    });
});
