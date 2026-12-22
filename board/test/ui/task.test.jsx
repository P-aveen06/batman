import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TaskPage from "../../src/ui/pages/TaskPage.jsx";
import { eventText, spanSummary } from "../../src/ui/components/TaskTimeline.jsx";

const PROJECT = { id: "shelfwise", name: "Shelfwise", repo: "owner/shelfwise", state: "running", sonar_project_key: null };

function needsYouTask(overrides = {}) {
    return {
        id: "t1",
        title: "Order list and draft form",
        type: "feature",
        autopilot: true,
        run_status: "needs_you",
        column: "build",
        held_from: null,
        attempt: 3,
        retry_limit: 3,
        blocker: {
            code: "retry_limit",
            detail: "Sonar's quality gate failed.",
            links: [{ label: "Sonar report", url: "https://sonarqube.us" }, { label: "Bad", url: "javascript:alert(1)" }],
        },
        needs_you_reason: null,
        pr_url: "https://github.com/owner/shelfwise/pull/12",
        module_id: "m1",
        module_position: 3,
        description: "Show all purchase orders in a list.",
        acceptance_criteria: [{ id: "AC1", text: "The list shows each order's supplier" }],
        out_of_scope: "the supplier pages",
        acceptance_checks: [{ id: "C1", title: "List", description: "Shows rows" }],
        ...overrides,
    };
}

function detail(task = needsYouTask(), extra = {}) {
    return {
        task,
        project: PROJECT,
        module: { id: "m1", title: "Purchase orders", total: 4 },
        blocks: { subtasks: 1, modules: [{ key: "low-stock", title: "Low stock" }] },
        spans: [{ started_at: "2026-12-22T08:04:00.000Z", ended_at: "2026-12-22T09:42:00.000Z", stage: "build", outcome: "waiting" }],
        sessions: [{
            session_id: "s1",
            task_id: "t1",
            attempt: 1,
            purpose: "write",
            model: null,
            started_at: "2026-12-22T08:05:00.000Z",
            ended_at: "2026-12-22T08:40:00.000Z",
            result: "completed",
            tokens: null,
            estimated_usd: null,
            files_changed: 2,
            summary: "Wrote the list",
        }],
        ...extra,
    };
}

const EVENTS = [
    {
        id: "e1",
        task_id: "t1",
        at: "2026-12-22T09:42:00.000Z",
        actor: "harness",
        kind: "result",
        summary: "validation: red",
        details: {
            job: "validation", outcome: "red", from: "validation", to: "build", attempt: 3,
            gate: "failed", remarks: "New-code coverage is 76% (target 80%).",
        },
    },
    { id: "e2", task_id: "t1", at: "2026-12-22T08:50:00.000Z", actor: "tirion", kind: "tirion_run", summary: "Tirion finished", details: { files_changed: 5 } },
    { id: "e3", task_id: "t1", at: "2026-12-22T08:00:00.000Z", actor: "you", kind: "created", summary: "Created", details: null },
];

let state;
let fetchMock;

function json(body, status = 200) {
    return { ok: status < 400, status, json: async () => body };
}

function routeFor(url, options = {}) {
    const method = options.method ?? "GET";
    if (url === "/api/tasks/t1" && method === "GET") return json(state.detail);
    if (url === "/api/tasks/t1/events") return json(state.events);
    return json({ error: `unexpected ${method} ${url}` }, 404);
}

function renderPage(id = "t1") {
    return render(<TaskPage params={{ task: id }} />);
}

beforeEach(() => {
    window.location.hash = "";
    state = { detail: detail(), events: EVENTS };
    fetchMock = vi.fn(async (url, options = {}) => routeFor(url, options));
    vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

// Lets a reload that the page started finish before the form is checked.
function pause() {
    return new Promise((resolve) => { setTimeout(resolve, 50); });
}

function callsTo(path, method = "GET") {
    return fetchMock.mock.calls.filter(([url, options]) => url === path && (options?.method ?? "GET") === method);
}

describe("TaskPage: needs you", () => {
    it("shows Loading until the task arrives, then the headline and the reason", async () => {
        renderPage();
        expect(screen.getByText("Loading…")).toBeInTheDocument();
        expect(await screen.findByRole("heading", { level: 1, name: "Order list and draft form" })).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "Still failing after 3 tries" })).toBeInTheDocument();
        expect(screen.getByText("Sonar's quality gate failed.")).toBeInTheDocument();
        expect(screen.getByText("Needs you")).toBeInTheDocument();
    });

    it("lists what is waiting from the blocks", async () => {
        renderPage();
        await screen.findByRole("heading", { name: "Still failing after 3 tries" });
        expect(screen.getByText("1 later subtask in this module")).toBeInTheDocument();
        expect(screen.getByText("Low stock, which needs this module")).toBeInTheDocument();
    });

    it("says nothing else is waiting when there are no blocks", async () => {
        state.detail = detail(undefined, { blocks: { subtasks: 0, modules: [] } });
        renderPage();
        expect(await screen.findByText("Nothing else is waiting for this.")).toBeInTheDocument();
    });

    it("links the pull request and the blocker links, only over https, in a new tab", async () => {
        renderPage();
        const pr = await screen.findByRole("link", { name: "Pull request" });
        expect(pr).toHaveAttribute("href", "https://github.com/owner/shelfwise/pull/12");
        expect(pr).toHaveAttribute("target", "_blank");
        expect(pr).toHaveAttribute("rel", "noopener noreferrer");
        expect(screen.getByRole("link", { name: "Sonar report" })).toHaveAttribute("href", "https://sonarqube.us");
        expect(screen.queryByRole("link", { name: "Bad" })).toBeNull();
    });

    it("explains the note for a retry limit and sends the note with the retry", async () => {
        const user = userEvent.setup();
        renderPage();
        expect(await screen.findByText("Batman keeps the code so far and reads your note first. You get one more try.")).toBeInTheDocument();
        await user.type(screen.getByLabelText("Try again with a note"), "Use the form library");
        await user.click(screen.getByRole("button", { name: "Try again with this note" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/retry", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/retry", "POST")[0][1].body)).toEqual({ notes: "Use the form library" });
    });

    it("sends the retry without notes when the note is empty", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Try again with this note" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/retry", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/retry", "POST")[0][1].body)).toEqual({});
    });

    it("shows only Try again, with its plain text, when no note is taken", async () => {
        state.detail = detail(needsYouTask({ column: "validation", held_from: null, blocker: { code: "ci_setup" }, attempt: 1 }));
        renderPage();
        expect(await screen.findByText("It repeats the step that failed.")).toBeInTheDocument();
        expect(screen.queryByLabelText("Try again with a note")).toBeNull();
        expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });

    it("says Batman plans again from the latest code when the code is not kept", async () => {
        state.detail = detail(needsYouTask({ column: "build", attempt: 1, blocker: { code: "question" } }));
        renderPage();
        expect(await screen.findByText("Batman plans this again from the latest code and reads your answer.")).toBeInTheDocument();
    });

    it("says Batman reads a note, not an answer, when the blocker is not a question", async () => {
        state.detail = detail(needsYouTask({ column: "build", attempt: 1, blocker: { code: "builder_failed" } }));
        renderPage();
        expect(await screen.findByText("Batman plans this again from the latest code and reads your note.")).toBeInTheDocument();
    });

    it("asks for an answer to a question, and sends it with the retry only once it is typed", async () => {
        const user = userEvent.setup();
        state.detail = detail(needsYouTask({ column: "build", attempt: 1, blocker: { code: "question", detail: "Which table?" } }));
        renderPage();
        expect(await screen.findByLabelText("Your answer")).toBeInTheDocument();
        expect(screen.getByLabelText("Your answer")).toHaveAttribute("placeholder", "Type your answer");
        const send = screen.getByRole("button", { name: "Send answer and try again" });
        expect(send).toBeDisabled();
        await user.type(screen.getByLabelText("Your answer"), "The orders table");
        expect(send).toBeEnabled();
        await user.click(send);
        await waitFor(() => expect(callsTo("/api/tasks/t1/retry", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/retry", "POST")[0][1].body)).toEqual({ notes: "The orders table" });
    });

    it("starts over from the latest code and says it goes back to To Do", async () => {
        const user = userEvent.setup();
        renderPage();
        expect(await screen.findByText("Start over puts it back in To Do with new tries.")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Start over from the latest code" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/move", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/move", "POST")[0][1].body).to).toBe("todo");
    });

    it("says the project is off when starting over", async () => {
        state.detail = { ...detail(), project: { ...PROJECT, state: "paused" } };
        renderPage();
        expect(await screen.findByText(/This project is off, so nothing starts by itself\./)).toBeInTheDocument();
    });

    it("leaves on hold, but not when it is already on hold", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Leave on hold" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/move", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/move", "POST")[0][1].body).to).toBe("on_hold");
    });

    it("hides Leave on hold when the subtask is already on hold", async () => {
        state.detail = detail(needsYouTask({ column: "on_hold" }));
        renderPage();
        await screen.findByRole("heading", { name: "Still failing after 3 tries" });
        expect(screen.queryByRole("button", { name: "Leave on hold" })).toBeNull();
    });

    it("shows the failure of a retry in place", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            options.method === "POST" ? json({ error: "Only needs-you subtasks can be retried" }, 409) : routeFor(url, options)
        ));
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Try again with this note" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Only needs-you subtasks can be retried");
    });
});

describe("TaskPage: other states", () => {
    it("shows the status, the wait and the next move for a subtask in To Do", async () => {
        const user = userEvent.setup();
        state.detail = detail(needsYouTask({ run_status: "idle", column: "todo", autopilot: false, attempt: 0, blocker: null }));
        renderPage();
        expect(await screen.findByText("To Do")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Start now" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/move", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/move", "POST")[0][1].body).to).toBe("build");
    });

    it("shows the wait text and the time it tries again", async () => {
        state.detail = detail(needsYouTask({ run_status: "paused", column: "build", wait_code: "usage_limit", resume_at: "2026-12-22T14:05:00.000Z", blocker: null }));
        renderPage();
        expect(await screen.findByText(/Paused: usage limit reached\. Tries again at/)).toBeInTheDocument();
    });

    it("offers the next stage only when done and Autopilot is off", async () => {
        state.detail = detail(needsYouTask({ run_status: "done", column: "build", autopilot: false, blocker: null }));
        renderPage();
        expect(await screen.findByRole("button", { name: "Next stage: Code Validation" })).toBeInTheDocument();
    });

    it("hides the next stage when Autopilot is on", async () => {
        state.detail = detail(needsYouTask({ run_status: "done", column: "build", autopilot: true, blocker: null }));
        renderPage();
        await screen.findByRole("button", { name: "Put on hold" });
        expect(screen.queryByRole("button", { name: /Next stage/ })).toBeNull();
    });

    it("resumes a subtask that was held from its stage", async () => {
        state.detail = detail(needsYouTask({ run_status: "idle", column: "on_hold", held_from: "validation", blocker: null }));
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole("button", { name: "Resume" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/move", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/move", "POST")[0][1].body).to).toBe("validation");
    });
});

describe("TaskPage: what was asked and editing", () => {
    it("shows the description, the criteria and what to leave alone", async () => {
        renderPage();
        expect(await screen.findByText("Show all purchase orders in a list.")).toBeInTheDocument();
        expect(screen.getByText("The list shows each order's supplier")).toBeInTheDocument();
        expect(screen.getByText("Leave alone: the supplier pages")).toBeInTheDocument();
    });

    it("lists the Planner's checks without a tick mark", async () => {
        renderPage();
        const heading = await screen.findByRole("heading", { name: "Checks the Planner wrote" });
        const section = heading.closest("section");
        expect(within(section).getByText("C1: List")).toBeInTheDocument();
        expect(within(section).getByText("Shows rows")).toBeInTheDocument();
    });

    it("hides the Planner's checks when there are none", async () => {
        state.detail = detail(needsYouTask({ acceptance_checks: [] }));
        renderPage();
        await screen.findByText("Show all purchase orders in a list.");
        expect(screen.queryByRole("heading", { name: "Checks the Planner wrote" })).toBeNull();
    });

    it("opens the edit form with the task's values and saves the changes", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => {
            if (options.method === "PATCH") return json({ ...needsYouTask(), title: "Order list" });
            return routeFor(url, options);
        });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Edit" }));
        const title = screen.getByLabelText("Title");
        expect(title).toHaveValue("Order list and draft form");
        await user.clear(title);
        await user.type(title, "Order list");
        await user.click(screen.getByRole("button", { name: "Save changes" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1", "PATCH")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1", "PATCH")[0][1].body)).toEqual({
            title: "Order list",
            description: "Show all purchase orders in a list.",
            type: "feature",
            acceptance_criteria: ["The list shows each order's supplier"],
            out_of_scope: "the supplier pages",
            autopilot: true,
        });
        expect(await screen.findByRole("button", { name: "Edit" })).toBeInTheDocument();
    });

    it("keeps what is typed in the edit form when the page reloads", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Edit" }));
        await user.type(screen.getByLabelText("Title"), " draft");
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        await pause();
        expect(screen.getByLabelText("Title")).toHaveValue("Order list and draft form draft");
    });

    it("keeps the note typed in the needs-you box when the page reloads", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.type(await screen.findByLabelText("Try again with a note"), "Keep the old totals");
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        await pause();
        expect(screen.getByLabelText("Try again with a note")).toHaveValue("Keep the old totals");
    });

    it("does not save an edit without a title", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Edit" }));
        await user.clear(screen.getByLabelText("Title"));
        expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
        expect(screen.getByText("Enter a title to save.")).toBeInTheDocument();
    });

    it("cancels the edit without saving", async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Edit" }));
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByLabelText("Title")).toBeNull();
        expect(callsTo("/api/tasks/t1", "PATCH")).toHaveLength(0);
    });

    it("shows a save error and keeps the form open", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            options.method === "PATCH" ? json({ error: "Type is not allowed" }, 400) : routeFor(url, options)
        ));
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole("button", { name: "Edit" }));
        await user.click(screen.getByRole("button", { name: "Save changes" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Type is not allowed");
        expect(screen.getByLabelText("Title")).toBeInTheDocument();
    });
});

describe("TaskPage: what Batman did, sessions and comments", () => {
    it("summarises the played time from the spans", async () => {
        renderPage();
        expect(await screen.findByText("Played for 1 h 38 min.")).toBeInTheDocument();
    });

    it("writes each event in plain words, newest first", async () => {
        renderPage();
        const items = (await screen.findByText("Try 3 didn't pass the Sonar gate")).closest("ol").querySelectorAll("li");
        expect(items).toHaveLength(3);
        expect(items[0]).toHaveTextContent("Try 3 didn't pass the Sonar gate");
        expect(items[0]).toHaveTextContent("New-code coverage is 76% (target 80%).");
        expect(items[1]).toHaveTextContent("Tirion finished");
        expect(items[1]).toHaveTextContent("5 files changed");
        expect(items[2]).toHaveTextContent("Subtask created");
    });

    it("shows the Tirion sessions with numbers that were recorded and says when they were not", async () => {
        renderPage();
        const section = (await screen.findByRole("heading", { name: "Tirion sessions" })).closest("section");
        expect(within(section).getByText("Try 1 · Write")).toBeInTheDocument();
        expect(within(section).getByText("Model not recorded")).toBeInTheDocument();
        expect(within(section).getByText("Not recorded")).toBeInTheDocument();
        expect(within(section).getByText("2 files changed")).toBeInTheDocument();
        expect(within(section).getByText("Wrote the list")).toBeInTheDocument();
        expect(within(section).queryByText("Estimate")).toBeNull();
    });

    it("shows the tokens in words and names a missing value as not recorded", async () => {
        const base = detail();
        const session = (fields) => ({ ...base.sessions[0], ...fields });
        state.detail = { ...base, sessions: [
            session({ session_id: "a", attempt: 1, tokens: { input: 700000, output: 12000 } }),
            session({ session_id: "b", attempt: 2, tokens: { input: null, output: 900 } }),
            session({ session_id: "c", attempt: 3, tokens: { input: 0 }, result: "failed" }),
            session({ session_id: "d", attempt: 4, result: null, ended_at: "2026-12-22T08:40:00.000Z" }),
            session({ session_id: "e", attempt: 5, result: null, ended_at: null }),
        ] };
        renderPage();
        const section = (await screen.findByRole("heading", { name: "Tirion sessions" })).closest("section");
        expect(within(section).getByText("700 thousand in, 12 thousand out")).toBeInTheDocument();
        expect(within(section).getByText("in not recorded, 900 out")).toBeInTheDocument();
        expect(within(section).getByText("0 in, out not recorded")).toBeInTheDocument();
        expect(within(section).getByText("Ended")).toBeInTheDocument();
        expect(within(section).getByText("Still running")).toBeInTheDocument();
    });

    it("posts a comment and clears the box", async () => {
        fetchMock.mockImplementation(async (url, options = {}) => (
            options.method === "POST" ? json({ id: "c1" }, 201) : routeFor(url, options)
        ));
        const user = userEvent.setup();
        renderPage();
        const box = await screen.findByLabelText("Comment");
        await user.type(box, "Check the totals");
        await user.click(screen.getByRole("button", { name: "Post comment" }));
        await waitFor(() => expect(callsTo("/api/tasks/t1/comments", "POST")).toHaveLength(1));
        expect(JSON.parse(callsTo("/api/tasks/t1/comments", "POST")[0][1].body)).toEqual({ text: "Check the totals" });
        await waitFor(() => expect(screen.getByLabelText("Comment")).toHaveValue(""));
    });

    it("shows a failed page load in place of the content", async () => {
        fetchMock.mockImplementation(async () => json({ error: "Not found" }, 404));
        renderPage("missing");
        expect(await screen.findByRole("alert")).toHaveTextContent("Not found");
    });

    it("shows the breadcrumb with the project, the module and the place in it", async () => {
        renderPage();
        const crumbs = await screen.findByRole("navigation", { name: "Breadcrumb" });
        expect(within(crumbs).getByRole("link", { name: "Shelfwise" })).toHaveAttribute("href", "#/projects/shelfwise");
        expect(within(crumbs).getByRole("link", { name: "Purchase orders" })).toHaveAttribute("href", "#/projects/shelfwise");
        expect(crumbs).toHaveTextContent("Subtask 3 of 4");
    });

    it("says Single subtask for a loose task and shows the chips", async () => {
        state.detail = detail(needsYouTask({ module_id: null, module_position: null, type: null, autopilot: false }), { module: null });
        renderPage();
        const crumbs = await screen.findByRole("navigation", { name: "Breadcrumb" });
        expect(crumbs).toHaveTextContent("Single subtask");
        expect(screen.getByText("Autopilot off")).toBeInTheDocument();
    });
});

describe("eventText and spanSummary", () => {
    it.each([
        [{ kind: "created", summary: "x" }, "Subtask created"],
        [{ kind: "moved", summary: "moved", details: { to: "validation" } }, "Moved to Code Validation"],
        [{ kind: "moved", summary: "moved", details: { to: "nowhere" } }, "moved"],
        [{ kind: "moved", actor: "harness", summary: "Moved by harness", details: { to: "validation" } }, "Moved by harness"],
        [{ kind: "picked_up" }, "Batman picked it up"],
        [{ kind: "acceptance_checks", details: { count: 3 } }, "Saved 3 acceptance checks"],
        [{ kind: "acceptance_checks", details: {} }, "Saved acceptance checks"],
        [{ kind: "hold" }, "Put on hold"],
        [{ kind: "resume" }, "Resumed"],
        [{ kind: "retry" }, "Another try was asked for"],
        [{ kind: "retry", actor: "harness", summary: "retry: harness" }, "retry: harness"],
        [{ kind: "waiting", details: { code: "network" } }, "Waiting: connection lost"],
        [{ kind: "waiting", details: {} }, "Waiting"],
        [{ kind: "pr_opened" }, "Pull request opened"],
        [{ kind: "pr_ready" }, "Pull request ready"],
        [{ kind: "claim", summary: "Claimed by harness" }, "Claimed by harness"],
        [{ kind: "step_failed", summary: "Step failed: lint" }, "Step failed: lint"],
        [{ kind: "limit_hit", summary: "Usage limit hit", details: { code: "usage_limit" } }, "Usage limit hit"],
        [{ kind: "tirion_run", summary: "Tirion ran" }, "Tirion ran"],
        [{ kind: "other", summary: "Something else" }, "Something else"],
        [{ kind: "other" }, "Event"],
    ])("reads %j as %j", (event, title) => {
        expect(eventText({ details: null, ...event }).title).toBe(title);
    });

    it("says a red validation try, with its number and remarks", () => {
        const red = (details, extra = {}) => eventText({ kind: "result", summary: "validation: red", details: { job: "validation", outcome: "red", ...details }, ...extra });
        expect(red({ attempt: 2, remarks: "Lint fails" })).toEqual({ title: "Try 2 didn't pass the checks", detail: "Lint fails" });
        expect(red({ remarks: "  " })).toEqual({ title: "A try didn't pass the checks", detail: null });
        expect(red({ attempt: 2, gate: "failed", remarks: "Coverage low" })).toEqual({ title: "Try 2 didn't pass the Sonar gate", detail: "Coverage low" });
        expect(red({ gate: "failed" }).title).toBe("A try didn't pass the Sonar gate");
    });

    it("says a red try that stopped and asked you", () => {
        const stopped = eventText({
            kind: "hold", summary: "validation: red", details: { job: "validation", outcome: "red", attempt: 3, to: "on_hold", remarks: "Out of tries" },
        });
        expect(stopped).toEqual({ title: "Try 3 didn't pass the checks", detail: "Out of tries. It stopped and asked you." });
        expect(eventText({ kind: "hold", summary: "x", details: { job: "validation", outcome: "red", attempt: 3, to: "on_hold" } }).detail)
            .toBe("It stopped and asked you.");
    });

    it("says a finished job in plain words", () => {
        expect(eventText({ kind: "result", summary: "build: done", details: { job: "build", outcome: "done" } }).title).toBe("Build finished");
        expect(eventText({ kind: "result", summary: "validation: done", details: { job: "validation", outcome: "done" } }).title).toBe("Checks passed");
        expect(eventText({ kind: "pr_opened", summary: "ship: done", details: { job: "ship", outcome: "done" } }).title)
            .toBe("Merged into the integration branch");
        expect(eventText({ kind: "result", summary: "ship: done", details: { job: "ship", outcome: "done" } }).title).toBe("ship: done");
    });

    it("says a stopped job with the step and the reason the API stored", () => {
        expect(eventText({
            kind: "result", summary: "validation: failed", details: { job: "validation", outcome: "failed", blocker: { code: "ci_setup", detail: "CI is down" } },
        })).toEqual({ title: "The checks step stopped", detail: "CI is down" });
        expect(eventText({ kind: "result", summary: "ship: failed", details: { job: "ship", outcome: "failed", remarks: "Conflict" } }))
            .toEqual({ title: "The merge step stopped", detail: "Conflict" });
        expect(eventText({ kind: "result", summary: "build: failed", details: { job: "build", outcome: "failed" } }))
            .toEqual({ title: "The build step stopped", detail: null });
    });

    it("says paused and waiting jobs", () => {
        expect(eventText({ kind: "result", summary: "build: paused", details: { job: "build", outcome: "paused" } }).title).toBe("Paused");
        expect(eventText({
            kind: "result", summary: "build: waiting", details: { job: "build", outcome: "waiting", wait: { code: "usage_limit", resume_at: null } },
        }).title).toBe("Waiting: usage limit reached");
        expect(eventText({ kind: "waiting", summary: "build: waiting", details: { job: "build", outcome: "waiting", wait: { code: "other" } } }).title)
            .toBe("Waiting");
    });

    it("says who asked for a retry, and keeps the harness summary for its own moves", () => {
        expect(eventText({ kind: "moved", actor: "harness", summary: "Moved by harness", details: { to: "validation" } }).title).toBe("Moved by harness");
        expect(eventText({ kind: "moved", actor: "you", summary: "moved", details: { to: "validation" } }).title).toBe("Moved to Code Validation");
    });

    it("gives no spans summary without spans, and counts only the played time", () => {
        expect(spanSummary([])).toBeNull();
        const summary = spanSummary([
            { started_at: "2026-12-22T08:00:00.000Z", ended_at: "2026-12-22T08:30:00.000Z" },
            { started_at: "2026-12-22T09:00:00.000Z", ended_at: "2026-12-22T09:15:00.000Z" },
        ], Date.parse("2026-12-22T10:00:00.000Z"));
        expect(summary).toEqual({ played: "45 min" });
    });

    it("counts an open span up to now", () => {
        const now = Date.parse("2026-12-22T08:10:00.000Z");
        expect(spanSummary([{ started_at: "2026-12-22T08:00:00.000Z", ended_at: null }], now)).toEqual({ played: "10 min" });
    });
});
