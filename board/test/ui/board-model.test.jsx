import { describe, expect, it } from "vitest";
import {
    applySavedCard, boardChip, cardPath, capMerged, chipKindFor, columns, countByColumn, countNeedsYou,
    defaultOpen, describeCard, describeCards, errorHint, flattenTasks, groupByModule, httpsUrl, matchesFilter,
    moduleChip, nextTaskId, orderModules, placeCard, progressKinds, subtaskRows, toBoardCards, tryText,
    typeLabel, waitingText, withTasks,
} from "../../src/ui/board-model.js";

const module = (overrides = {}) => ({
    id: "m1", title: "Alpha", status: "in_progress", total: 4, merged: 1, position: 1, waiting_for: [], tasks: [],
    ...overrides,
});
const task = (overrides = {}) => ({
    id: "t1", title: "Task", column: "todo", position: 1, module_id: "m1", module_position: 1,
    run_status: "idle", attempt: 0, retry_limit: 3, merged_at: null, wait_code: null, blocker: null,
    needs_you_reason: null, pr_url: null, ...overrides,
});

describe("columns and card placement", () => {
    it("lists the five columns with their captions in order", () => {
        expect(columns.map(({ key, title }) => [key, title])).toEqual([
            ["todo", "To Do"], ["build", "Build"], ["validation", "Code Validation"],
            ["in_pr", "In PR"], ["on_hold", "On Hold"],
        ]);
        expect(columns[2].emptyMessage).toBe("Nothing is being checked right now.");
    });

    it("gives the Build and Code Validation columns their tools, in order, and the others none", () => {
        expect(columns.filter(({ tools }) => tools).map(({ key, tools }) => [key, tools])).toEqual([
            ["build", ["Tirion CLI", "Omega Agent"]],
            ["validation", ["Sonar", "Omega Agent"]],
        ]);
        expect(columns.filter(({ tools }) => !tools).map(({ key }) => key)).toEqual(["todo", "in_pr", "on_hold"]);
    });

    it("turns API columns into cards in position order without changing the input", () => {
        const late = { id: "late", position: 4 };
        const early = { id: "early", position: 1 };
        const tasks = { todo: [late, early], build: [{ id: "building", position: 2 }] };
        expect(toBoardCards(tasks).map(({ id, status, column }) => [id, status, column])).toEqual([
            ["early", "todo", "todo"], ["late", "todo", "todo"], ["building", "build", "build"],
        ]);
        expect(tasks.todo).toEqual([late, early]);
        expect(toBoardCards(undefined)).toEqual([]);
    });

    it("places a card at an index in its column, or at the end when no index is given", () => {
        const cards = [
            { id: "a", status: "todo" }, { id: "b", status: "todo" }, { id: "c", status: "build" },
        ];
        expect(placeCard(cards, { id: "c", status: "todo" }, 0).map(({ id }) => id)).toEqual(["c", "a", "b"]);
        expect(placeCard(cards, { id: "c", status: "todo" }).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    });

    it("applies a saved card at its returned position, or keeps the given order without one", () => {
        const cards = toBoardCards({ todo: [{ id: "a", position: 1 }], build: [{ id: "b", position: 1 }] });
        const moved = applySavedCard(cards, { id: "a", column: "build", position: 2, title: "Moved" });
        expect(moved.filter(({ status }) => status === "build").map(({ id, title }) => [id, title]))
            .toEqual([["b", undefined], ["a", "Moved"]]);
        const kept = applySavedCard(cards, { id: "a", column: "todo", title: "Kept" });
        expect(kept.find(({ id }) => id === "a")).toMatchObject({ title: "Kept", status: "todo" });
    });

    it("flattens and groups tasks", () => {
        expect(flattenTasks({ todo: [{ id: 1 }], build: [{ id: 2 }] }).map(({ id }) => id)).toEqual([1, 2]);
        expect(flattenTasks(null)).toEqual([]);
        const grouped = groupByModule([{ id: "a", module_id: "m1" }, { id: "b", module_id: null }, { id: "c", module_id: "m1" }]);
        expect([...grouped.keys()]).toEqual(["m1"]);
        expect(grouped.get("m1").map(({ id }) => id)).toEqual(["a", "c"]);
    });

    it("sorts a module's tasks by module position", () => {
        const view = withTasks(module(), [{ id: "b", module_position: 2 }, { id: "a", module_position: 1 }]);
        expect(view.tasks.map(({ id }) => id)).toEqual(["a", "b"]);
    });

    it("finds the next task only inside the same project", () => {
        expect(nextTaskId({ next: { task_id: "x", project_id: "p1" } }, "p1")).toBe("x");
        expect(nextTaskId({ next: { task_id: "x", project_id: "p2" } }, "p1")).toBeNull();
        expect(nextTaskId(null, "p1")).toBeNull();
    });

    it("orders modules by position", () => {
        expect(orderModules([{ id: "b", position: 2 }, { id: "a", position: 1 }]).map(({ id }) => id)).toEqual(["a", "b"]);
    });
});

describe("labels and links", () => {
    it.each([
        ["https://example.test/pr/1", "https://example.test/pr/1"],
        ["http://example.test", "http://example.test"],
        ["javascript:alert(1)", null],
        [null, null],
    ])("keeps only http(s) links: %s", (url, expected) => {
        expect(httpsUrl(url)).toBe(expected);
    });

    it.each([["feature", "Feature"], ["bug", "Bug"], ["chore", "Chore"], [null, null], ["other", null]])(
        "labels type %s as %s", (type, label) => expect(typeLabel(type)).toBe(label),
    );

    it("lists the modules a module waits for, or says it waits for an earlier module", () => {
        expect(waitingText({ waiting_for: [{ key: "a", title: "Beta orders" }, { key: "b", title: "Gamma" }] }))
            .toBe("Waits for Beta orders, Gamma");
        expect(waitingText({ waiting_for: [] })).toBe("Waits for an earlier module");
        expect(waitingText({})).toBe("Waits for an earlier module");
    });

    it.each([
        ["done", { kind: "ok", text: "All merged" }],
        ["needs_you", { kind: "you", text: "Needs you" }],
        ["in_progress", { kind: "run", text: "In progress" }],
        ["todo", { kind: "wait", text: "To do" }],
        ["unknown", { kind: "wait", text: "To do" }],
    ])("gives a module in state %s the chip %j", (status, chip) => {
        expect(moduleChip(module({ status }))).toEqual(chip);
    });

    it("says a waiting module waits for the modules it depends on", () => {
        expect(moduleChip(module({ status: "waiting", waiting_for: [{ key: "a", title: "Alpha" }] })))
            .toEqual({ kind: "wait", text: "Waits for Alpha" });
    });

    it("opens modules that need you or are in progress by default", () => {
        expect(defaultOpen(module({ status: "needs_you" }))).toBe(true);
        expect(defaultOpen(module({ status: "in_progress" }))).toBe(true);
        expect(defaultOpen(module({ status: "todo" }))).toBe(false);
    });

    it.each([
        ["Needs you", "you"], ["Merged", "ok"], ["Building", "run"], ["Writing the code", "run"],
        ["Being checked", "run"], ["Merging", "pr"], ["Checks passed", "ok"], ["Build finished", "wait"],
        ["Queued", "wait"], ["Queued for checks", "wait"], ["Queued to merge", "wait"],
        ["Opening its pull request", "wait"], ["Next up", "wait"], ["Paused", "wait"],
    ])("maps the label %s to the %s chip", (text, kind) => {
        expect(chipKindFor(text)).toBe(kind);
    });

    it("shows the module and subtask position, or the module alone when there is no position", () => {
        expect(cardPath(task({ module_position: 3 }), module({ title: "Alpha", total: 4 }))).toBe("Alpha, 3 of 4");
        expect(cardPath(task({ module_position: null }), module({ title: "Alpha" }))).toBe("Alpha");
        expect(cardPath(task({ module_position: 2 }), module({ total: null }))).toBe("Alpha, 2");
        expect(cardPath(task(), null)).toBe("Single subtask");
    });

    it.each([
        [{ attempt: 1, retry_limit: 3 }, "Try 1 of 3"],
        [{ attempt: 2, retry_limit: null }, "Try 2"],
        [{ attempt: 0 }, null],
        [{ attempt: null }, null],
    ])("describes tries for %j", (fields, text) => {
        expect(tryText(task(fields))).toBe(text);
    });
});

describe("subtask and card chips", () => {
    it("labels subtasks from their state, the next task and the earlier unmerged subtask", () => {
        const earlier = task({ id: "e", module_position: 1, column: "todo" });
        const rows = subtaskRows(withTasks(module(), [
            task({ id: "a", module_position: 0, merged_at: "2026-12-20T10:00:00Z", column: "in_pr" }),
            earlier,
            task({ id: "n", module_position: 2, column: "todo" }),
            task({ id: "w", module_position: 3, column: "todo" }),
            task({ id: "b", module_position: 4, column: "build", run_status: "running" }),
            task({ id: "q", module_position: 5, column: "build", run_status: "queued" }),
            task({ id: "y", module_position: 6, column: "build", run_status: "needs_you" }),
        ]), "n");
        expect(rows.map(({ label }) => label.text)).toEqual([
            "Merged", "To Do", "Next up", "Waiting for subtask 1", "Building", "Queued", "Needs you",
        ]);
        expect(progressKinds(rows)).toEqual(["ok", "wait", "wait", "wait", "run", "wait", "you"]);
    });

    it.each([
        [{ column: "validation", run_status: "running" }, "Being checked", "run"],
        [{ column: "validation" }, "Queued for checks", "wait"],
        [{ column: "in_pr", run_status: "running" }, "Merging", "pr"],
        [{ column: "in_pr" }, "Queued to merge", "wait"],
        [{ column: "on_hold" }, "On hold", "wait"],
    ])("labels a subtask in %j", (fields, text, kind) => {
        const [row] = subtaskRows(withTasks(module(), [task(fields)]), null);
        expect(row.label).toEqual({ kind, text });
    });

    it("shows the card chip for each state, and nothing for a plain To Do card", () => {
        expect(boardChip(task({ run_status: "needs_you" }), null, null)).toEqual({ kind: "you", text: "Needs you" });
        expect(boardChip(task({ column: "build", run_status: "running" }), null, null))
            .toEqual({ kind: "run", text: "Writing the code" });
        expect(boardChip(task({ column: "build", run_status: "paused", wait_code: "usage_limit" }), null, null))
            .toEqual({ kind: "wait", text: "Paused: usage limit reached" });
        expect(boardChip(task({ column: "build", run_status: "paused", wait_code: null }), null, null))
            .toEqual({ kind: "wait", text: "Paused" });
        expect(boardChip(task(), null, null)).toBeNull();
        expect(boardChip(task({ column: "in_pr", merged_at: "2026-12-20T10:00:00Z" }), null, null))
            .toEqual({ kind: "ok", text: "Merged" });
    });

    it("says a To Do card waits for its module, unless it is the next task", () => {
        const waiting = module({ status: "waiting", waiting_for: [{ key: "x", title: "Beta" }] });
        expect(boardChip(task(), waiting, null)).toEqual({ kind: "wait", text: "Waits for Beta" });
        expect(boardChip(task({ id: "t1" }), waiting, "t1")).toEqual({ kind: "wait", text: "Next up" });
    });

    it("describes a card with a reason only while it needs you", () => {
        const needs = describeCard(task({ run_status: "needs_you", needs_you_reason: "Needs a decision" }), null, null);
        expect(needs.reason).toBe("Needs a decision");
        expect(describeCard(task(), null, null).reason).toBeNull();
        expect(describeCard(task({ pr_url: "https://example.test/pr/9" }), null, null).prUrl)
            .toBe("https://example.test/pr/9");
    });

    it("describes every card with its own module's subtasks", () => {
        const cards = toBoardCards({
            todo: [task({ id: "t2", module_position: 2, column: "todo" })],
            build: [task({ id: "t1", module_position: 1, column: "build", run_status: "running" })],
        });
        const info = describeCards(cards, [module({ title: "Alpha", total: 2 })], null);
        expect(info.get("t1")).toMatchObject({ path: "Alpha, 1 of 2", chip: { text: "Writing the code" } });
        expect(info.get("t2").path).toBe("Alpha, 2 of 2");
    });
});

describe("filters, merged cap and counts", () => {
    const cards = [
        task({ id: "a", title: "Order page", column: "todo" }),
        task({ id: "b", title: "Gamma", column: "build", run_status: "needs_you", needs_you_reason: "Needs a decision", module_id: "m2" }),
        task({ id: "c", title: "Notes", column: "todo", blocker: { code: "question", detail: "Which page?" }, module_id: null }),
    ];

    it("filters by search text in the title or reason, by module and by needs you", () => {
        expect(matchesFilter(cards[0], { query: "  ORDER " })).toBe(true);
        expect(matchesFilter(cards[0], { query: "stock" })).toBe(false);
        expect(matchesFilter(cards[1], { query: "decision" })).toBe(true);
        expect(matchesFilter(cards[2], { query: "which" })).toBe(true);
        expect(matchesFilter(cards[0], { moduleId: "m2" })).toBe(false);
        expect(matchesFilter(cards[1], { moduleId: "m2" })).toBe(true);
        expect(matchesFilter(cards[0], { needsYouOnly: true })).toBe(false);
        expect(matchesFilter(cards[1], { needsYouOnly: true })).toBe(true);
        expect(matchesFilter({ title: null }, {})).toBe(true);
    });

    it("keeps the newest merged cards in In PR and counts the rest", () => {
        const merged = Array.from({ length: 12 }, (_, index) => task({
            id: `m${index}`, column: "in_pr", merged_at: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
        }));
        const open = task({ id: "open", column: "in_pr", merged_at: null });
        const { visible, hidden } = capMerged([...merged, open]);
        expect(hidden).toBe(2);
        expect(visible.map(({ id }) => id)).not.toContain("m0");
        expect(visible.map(({ id }) => id)).not.toContain("m1");
        expect(visible).toContainEqual(expect.objectContaining({ id: "m11" }));
        expect(visible).toContainEqual(expect.objectContaining({ id: "open" }));
        expect(capMerged([]).hidden).toBe(0);
    });

    it("counts cards per column and those that need you", () => {
        expect(countByColumn(cards)).toEqual({ todo: 2, build: 1, validation: 0, in_pr: 0, on_hold: 0 });
        expect(countByColumn([{ column: "other" }])).toMatchObject({ other: 1 });
        expect(countNeedsYou(cards)).toBe(1);
    });
});

describe("error hints", () => {
    it.each([
        ["Cannot move from On Hold to Build", "Move it back to where it was held from to resume, or drop it in To Do to start over."],
        ["Task job is not done yet", "Wait for the current job to finish, or move the card to On Hold to pause it."],
        ["Cannot move a running task to To Do", "Move it to On Hold first to pause the running job."],
        ["Cannot move from To Do to In PR", "Cards advance one stage at a time: To Do → Build → Code Validation → In PR."],
        ["Daily runs used today: 400 of 400", "Your daily run limit resets at midnight IST."],
    ])("hints for %s", (message, hint) => {
        expect(errorHint(message)).toBe(hint);
    });

    it("gives no hint for other messages", () => {
        expect(errorHint("Something else")).toBeNull();
    });
});
