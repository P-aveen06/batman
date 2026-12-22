import { describe, expect, it } from "vitest";
import {
    buildModuleBody,
    buildTaskBody,
    criteriaCountLabel,
    cleanList,
    draftProblems,
    emptyDraft,
    emptySubtask,
    insertAt,
    moduleKey,
    moveItem,
    removeAt,
    replaceAt,
    requestPreview,
    slugify,
    splitLines,
    subtaskButtonLabel,
    taskProblems,
    toggleValue,
    updateAt,
} from "../../src/ui/module-draft.js";

function filledDraft() {
    return {
        ...emptyDraft("shelfwise"),
        title: "Price history",
        goal: "  The shop owner can see changes.  ",
        depends_on: ["products"],
        criteria: ["Every change is kept", "  "],
        tasks: [
            { ...emptySubtask("Record price changes"), type: "bug", description: " Save the old price. ", criteria: ["Editing adds one entry", ""], out_of_scope: "The product list" },
            { ...emptySubtask("   "), criteria: ["ignored because blank"] },
            emptySubtask("Filter the history"),
        ],
    };
}

describe("slugify and key", () => {
    it.each([
        ["Price history", "price-history"],
        ["  Hello, World!  ", "hello-world"],
        ["Ünïcode & symbols", "n-code-symbols"],
        ["", ""],
    ])("turns %j into %j", (text, expected) => {
        expect(slugify(text)).toBe(expected);
    });

    it("caps the key at 60 characters without a trailing dash", () => {
        const key = slugify(`${"a".repeat(59)} b`);
        expect(key).toBe("a".repeat(59));
        expect(key.length).toBeLessThanOrEqual(60);
    });

    it("uses an edited key when one is set, even an empty one", () => {
        expect(moduleKey({ title: "Price history", keyOverride: null })).toBe("price-history");
        expect(moduleKey({ title: "Price history", keyOverride: " prices " })).toBe("prices");
        expect(moduleKey({ title: "Price history", keyOverride: "" })).toBe("");
    });
});

describe("pasted lists", () => {
    it("splits lines, removes bullets and numbers, and drops blank lines", () => {
        expect(splitLines("- Record prices\n\n2. Show the list\r\n  • Filter\n")).toEqual([
            "Record prices", "Show the list", "Filter",
        ]);
    });

    it("keeps plain text as it is", () => {
        expect(splitLines("One line")).toEqual(["One line"]);
    });

    it("cleanList trims and drops blanks", () => {
        expect(cleanList([" a ", "", "   ", "b"])).toEqual(["a", "b"]);
    });
});

describe("module body", () => {
    it("builds the body from trimmed values and drops empty optional fields", () => {
        const body = buildModuleBody(filledDraft());
        expect(body).toEqual({
            key: "price-history",
            title: "Price history",
            goal: "The shop owner can see changes.",
            depends_on: ["products"],
            autopilot: true,
            acceptance_criteria: ["Every change is kept"],
            tasks: [
                {
                    title: "Record price changes",
                    type: "bug",
                    acceptance_criteria: ["Editing adds one entry"],
                    description: "Save the old price.",
                    out_of_scope: "The product list",
                },
                { title: "Filter the history", type: "feature", acceptance_criteria: [] },
            ],
        });
    });

    it("leaves goal, depends_on and description out when they are empty", () => {
        const body = buildModuleBody({ ...emptyDraft("p"), title: "Only", goal: "", tasks: [emptySubtask("One")] });
        expect(body).not.toHaveProperty("goal");
        expect(body).not.toHaveProperty("depends_on");
        expect(body.tasks[0]).not.toHaveProperty("description");
        expect(body.tasks[0]).not.toHaveProperty("out_of_scope");
    });

    it("the request preview carries exactly the body that will be sent", () => {
        const draft = filledDraft();
        const preview = requestPreview({ ...draft, project: "shelfwise" });
        const [line, auth] = preview.split("\n");
        expect(line).toBe("POST /api/projects/shelfwise/modules");
        expect(auth).toBe("Authorization: Bearer <your key>");
        expect(JSON.parse(preview.slice(preview.indexOf("{")))).toEqual(buildModuleBody(draft));
    });

    it("the preview names a placeholder project when none is chosen", () => {
        expect(requestPreview(emptyDraft()).split("\n")[0]).toBe("POST /api/projects/project-id/modules");
    });
});

describe("draft problems", () => {
    it("asks for everything a module needs", () => {
        const problems = draftProblems(emptyDraft());
        expect(problems).toEqual(expect.arrayContaining([
            "Choose a project.", "Name the module.", "Add at least one subtask.",
        ]));
    });

    it("is empty for a sendable draft", () => {
        expect(draftProblems({ ...filledDraft(), project: "shelfwise" })).toEqual([]);
    });

    it("reports too many subtasks, long titles and too many criteria", () => {
        const many = Array.from({ length: 51 }, (_, index) => emptySubtask(`Task ${index}`));
        expect(draftProblems({ ...emptyDraft("p"), title: "T", tasks: many })).toContain("A module takes up to 50 subtasks.");
        const long = { ...emptySubtask("x".repeat(201)) };
        expect(draftProblems({ ...emptyDraft("p"), title: "T", tasks: [long] })[0]).toBe("Subtask 1: the title is longer than 200 characters.");
        const criteria = Array.from({ length: 21 }, (_, index) => `c${index}`);
        expect(draftProblems({ ...emptyDraft("p"), title: "T", criteria, tasks: [emptySubtask("a")] })).toContain("At most 20 module-wide criteria.");
    });

    it("reports a criterion that is too long and an empty key", () => {
        const subtask = { ...emptySubtask("a"), criteria: ["y".repeat(501)] };
        expect(draftProblems({ ...emptyDraft("p"), title: "T", tasks: [subtask] })).toContain("Subtask 1: a criterion is longer than 500 characters.");
        expect(draftProblems({ ...emptyDraft("p"), title: "T", keyOverride: "", tasks: [emptySubtask("a")] })).toContain("The key from the title is empty. Type a key in Show API request.");
    });

    it("checks a single subtask for a loose task", () => {
        expect(taskProblems(null, emptySubtask(""))).toEqual(["Choose a project.", "Name the subtask."]);
        expect(taskProblems("p", emptySubtask("Fix it"))).toEqual([]);
    });

    it("builds the loose task body", () => {
        expect(buildTaskBody("p", { ...emptySubtask("  Fix it "), criteria: ["Works"] }, false)).toEqual({
            title: "Fix it",
            type: "feature",
            acceptance_criteria: ["Works"],
            project_id: "p",
            autopilot: false,
        });
    });
});

describe("list edits", () => {
    it("labels the add button with the count", () => {
        expect(subtaskButtonLabel(1)).toBe("Add module with 1 subtask");
        expect(subtaskButtonLabel(3)).toBe("Add module with 3 subtasks");
    });

    it("counts criteria in words", () => {
        expect(criteriaCountLabel(0)).toBe("Add criteria");
        expect(criteriaCountLabel(1)).toBe("1 criterion");
        expect(criteriaCountLabel(2)).toBe("2 criteria");
    });

    it("updates, replaces, inserts and removes without changing the original", () => {
        const list = ["a", "b"];
        expect(updateAt([{ id: 1 }, { id: 2 }], 1, { id: 3 })).toEqual([{ id: 1 }, { id: 3 }]);
        expect(replaceAt(list, 0, "z")).toEqual(["z", "b"]);
        expect(insertAt(list, 1, ["x", "y"])).toEqual(["a", "x", "y", "b"]);
        expect(removeAt(list, 0)).toEqual(["b"]);
        expect(list).toEqual(["a", "b"]);
    });

    it("moves an item up or down and ignores moves past the ends", () => {
        const list = ["a", "b", "c"];
        expect(moveItem(list, 0, 1)).toEqual(["b", "a", "c"]);
        expect(moveItem(list, 2, -1)).toEqual(["a", "c", "b"]);
        expect(moveItem(list, 0, -1)).toBe(list);
        expect(moveItem(list, 2, 1)).toBe(list);
    });

    it("toggles a value in and out", () => {
        expect(toggleValue(["a"], "b")).toEqual(["a", "b"]);
        expect(toggleValue(["a", "b"], "a")).toEqual(["b"]);
    });
});
