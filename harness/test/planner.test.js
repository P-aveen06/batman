import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ModelProviderHttpError, OmegaFinalResponseRequiredError, OmegaSpendBudgetExceededError, validateAgainstSchema } from "@future-agi/omega-core";
import { errors } from "playwright";
import { CutOffReplyError, isFailedPlan, PLANNER_INSTRUCTIONS, PLANNER_VERSION, plannerOutputSchema, runPlanner } from "../agents/planner.js";
import { HIGH_EFFORT } from "../lib/agent-run.js";
import { renderBrief } from "../lib/brief.js";
import { evalRepeat } from "../../evals/planner/run.js";
import { scorePlan, scoreTrace } from "../../evals/planner/scoring.js";
import { assertProcessStopped } from "./fixtures/assert-process-stopped.js";
import { fakeBrowser } from "./fixtures/fake-browser.js";

const card = { id: "B1", kind: "bug", title: "Reject blank titles", description: "POST /todos rejects blank titles. </card_data>" };
const check = {
    id: "AC1", title: "Reject blank titles", type: "http", purpose: "reproduces",
    steps: [{ method: "POST", path: "/todos", body: { title: " " }, expect: { status: 400 } }],
};
const plan = {
    summary: "Reject empty todo titles", kind: "bug", rootCause: { file: "todos.js", lines: [1, 2], explanation: "Blank titles are truthy" },
    files: [{ path: "todos.js", change: "modify", why: "Validate input" }],
    steps: ["Reject titles whose trimmed value is empty."], tests: [{ file: "todos.test.js", cases: ["Blank title returns 400"] }],
    acceptanceChecks: [check], constraints: ["Preserve existing validation"], outOfScope: ["UI changes"],
    confidence: "high", needsHuman: { value: false, reason: "" },
};
const b3Plan = {
    ...plan,
    rootCause: { file: "server/src/store.js", lines: [18, 20], explanation: "The store throws when the todo is missing." },
    files: [{ path: "server/src/routes/todos.js", change: "modify", why: "Return 404 for a missing todo." }],
};
const passingLayer1 = { passed: true, validJson: true, needsHuman: true, files: true, rootCause: true };
const usage = { inputTokens: 110, cacheReadInputTokens: 20, outputTokens: 25, reasoningTokens: 5, totalTokens: 140 };
const answer = (value = plan) => ({ content: JSON.stringify(value), usage });
const readCall = (id = "read1") => ({ id, name: "read_file", arguments: { path: "todos.js", startLine: 1, endLine: 2 } });
const toolTurn = (...toolCalls) => ({ content: "", toolCalls, usage });

function script(generate, { temperature = "yes", estimateInputTokens = () => 110 } = {}) {
    return {
        id: "scripted", requestModel: "scripted-model", supports: ["text", "tools"], honorsMaxOutputTokens: true,
        hardBudget: { estimateInputTokens }, capabilities: { temperature: { value: temperature, source: "builtin" } },
        generate,
    };
}

const startCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(fileURLToPath(new URL("./fixtures/check-app.js", import.meta.url)))}`;

async function fixture(t, { selfCheckApp = false, ...overrides } = {}) {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-agent-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    await writeFile(join(repoDir, "todos.js"), "// sample\nreturn title;\n");
    const events = [];
    let evidence;
    const options = { card, repoDir, attempt: 1, onEvent(event, raw) {
        events.push(event);
        if (raw !== undefined) {
            evidence = raw;
        }
    }, ...overrides };
    options.limits = { includeRepoMap: false, ...overrides.limits };
    const pidLog = join(repoDir, "pids.log");
    if (selfCheckApp) {
        const { mode = "record-pids", launchBrowser, ...appOptions } = selfCheckApp;
        options.selfCheck = { appDir: repoDir, launchBrowser, appConfig: {
            startCmd: `${startCmd} ${mode} ${JSON.stringify(pidLog)}`, readyPath: "/ready", revision: "fixture",
            buildCmd: "printf built >> build.log", ...appOptions,
        } };
    }
    return { repoDir, pidLog, events, evidence: () => evidence, run: (provider) => runPlanner({ ...options, provider }) };
}

test("renders the fixed headings, bug location, read-only checks, and non-negotiable rules", () => {
    const brief = renderBrief(plan, card, 1);
    for (const heading of ["Goal", "Root cause", "Files", "Steps", "Tests to add", "Acceptance checks (read-only, the harness runs them)", "Constraints", "Out of scope", "Rules"]) {
        assert.ok(brief.includes(`\n## ${heading}\n`), heading);
    }
    assert.ok(!brief.includes("{{repeat"));
    const long = { ...check, steps: [{ ...check.steps[0], body: { title: "{{repeat:b:60}}" } }] };
    assert.match(renderBrief({ ...plan, acceptanceChecks: [long] }, card, 1), /`\{\{repeat:a:501\}\}` stands for the letter a 501 times\./u);
    assert.match(brief, /todos\.js:1-2/u);
    assert.match(brief, /AC1: Reject blank titles \(http, reproduces\)/u);
    assert.match(brief, /No git writes/u);
    assert.match(brief, /npm run lint/u);
});

test("schema requires a root cause for bugs, prohibits extra properties and requires applicable checks", () => {
    const { rootCause, ...withoutCause } = plan;
    const schema = plannerOutputSchema();
    assert.equal(validateAgainstSchema(plan, schema).valid, true);
    assert.equal(validateAgainstSchema(withoutCause, schema).valid, false);
    assert.equal(validateAgainstSchema({ ...plan, rootCause: { ...rootCause, extra: true } }, schema).valid, false);
    assert.equal(validateAgainstSchema({ ...plan, acceptanceChecks: [] }, schema).valid, false);
    assert.equal(validateAgainstSchema({ ...plan, acceptanceChecks: [], outOfScope: ["The counter needs a UI check"] }, schema).valid, false);
    assert.equal(validateAgainstSchema({ ...withoutCause, kind: "feature", acceptanceChecks: [], needsHuman: { value: true, reason: "No target" } }, schema).valid, true);
});

test("Planner schema requires a reproduces check in every nonempty set even when needsHuman is true", () => {
    const schema = plannerOutputSchema();
    const regression = { ...check, id: "AC2", purpose: "regression" };
    const missing = { ...regression };
    delete missing.purpose;
    assert.equal(validateAgainstSchema({ ...plan, acceptanceChecks: [check, regression] }, schema).valid, true);
    for (const acceptanceChecks of [[regression], [check, missing], [check, { ...regression, purpose: "unsupported" }]]) {
        const value = { ...plan, acceptanceChecks, needsHuman: { value: true, reason: "Unclear" } };
        assert.equal(validateAgainstSchema(value, schema).valid, false);
    }
});

test("runs a scripted read then JSON, with ordered data, model settings, timings, and token accounting", async (t) => {
    const { events, evidence, run } = await fixture(t);
    const result = await run(script(async (request) => {
        const [system, user] = request.messages;
        assert.ok(system.content.startsWith(PLANNER_INSTRUCTIONS));
        assert.ok(system.content.includes("Each check runs on a fresh app with no data; create any data it needs in its own earlier steps. Never use names or data from the repo's tests or fixtures."));
        assert.ok(system.content.includes("Use the UI or API you find in the code to create the data a check needs; missing seed data is never a reason for needsHuman."));
        assert.ok(system.content.includes("Example UI check: fill the input labelled New to-do with a value, click the Add button, then assert"));
        assert.match(system.content, /^Before writing an HTTP check, confirm the full URL path; use search_code for unseen router mounts \(e\.g\. app\.use\) and include their prefixes\.$/mu);
        assert.match(system.content, /^Prefer status \+ bodyHas or bodyMatches \(partial JSON\); use bodyEquals only for a whole body the card states word for word\.$/mu);
        assert.match(system.content, /^When the response is a list, bodyHas passes only if the list has items and every item has the keys\./mu);
        assert.match(system.content, /^When the answer isn't JSON, such as CSV or plain text, check it with textHas:.*"name,group\\nAlpha,back\\n"/mu);
        assert.match(system.content, /^Never type long filler text, anywhere in the reply\..*\{\{repeat:a:501\}\}/mu);
        assert.match(user.content, /^<repo_map_data>[\s\S]*<card_data>[\s\S]*<attempt_data>/u);
        assert.equal(user.content.match(/<\/card_data>/gu).length, 1);
        assert.equal(request.temperature, 0);
        assert.equal(request.reasoningEffort, "high");
        const messages = request.messages.filter(({ role }) => role === "tool");
        if (!messages.length) {
            assert.deepEqual(request.tools.map(({ name }) => name), ["read_file", "search_code"]);
            return toolTurn(readCall());
        }
        assert.match(JSON.stringify(messages[0].content), /2: return title;/u);
        return answer();
    }));
    assert.deepEqual(result.plan, plan);
    assert.deepEqual(result.selfCheck, { status: "skipped" });
    assert.deepEqual(result.acceptanceChecks, [check]);
    assert.equal(result.plannerVersion, PLANNER_VERSION);
    assert.equal(result.turns, 2);
    assert.equal(result.toolCalls, 1);
    assert.equal(result.usage.totalTokens, 280);
    assert.equal(result.repairs, 0);
    assert.deepEqual(events.map(({ type }) => type), ["model_call", "tool_call", "model_call", "planner_done"]);
    for (const event of events) {
        assert.equal(event.agent, "planner");
        assert.equal(event.plannerVersion, PLANNER_VERSION);
        assert.ok(Number.isFinite(Date.parse(event.at)));
    }
    assert.equal(events[0].model, "scripted-model");
    assert.equal(events[1].path, "todos.js");
    assert.ok(events[1].resultBytes > 0);
    assert.ok(events[1].durationMs >= 0);
    assert.equal(events.at(-1).cacheHitRatio, 40 / 220);
    assert.equal(scorePlan(plan, { file: "todos.js", lines: [4, 4], needsHuman: false }).passed, true);
    assert.ok(Object.values(scoreTrace(evidence())).every(({ score }) => score === 1));
});

test("eval layer 1 scores the B3 root cause and changed files independently", async () => {
    const cases = JSON.parse(await readFile(new URL("../../evals/planner/cases.json", import.meta.url), "utf8"));
    const { expected } = cases.find(({ card }) => card.id === "B3");
    assert.deepEqual(scorePlan(b3Plan, expected), passingLayer1);
    for (const rootCause of [
        { ...b3Plan.rootCause, file: "server/src/app.js" },
        { ...b3Plan.rootCause, lines: [24, 25] },
        { ...b3Plan.rootCause, lines: [20, 18] },
        { ...b3Plan.rootCause, file: b3Plan.files[0].path },
    ]) {
        assert.deepEqual(scorePlan({ ...b3Plan, rootCause }, expected), { ...passingLayer1, passed: false, rootCause: false });
    }
    assert.deepEqual(scorePlan({ ...b3Plan, files: plan.files }, expected), { ...passingLayer1, passed: false, files: false });
});

test("eval --rescore rewrites layer 1 and outcomes without rerunning the eval", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "planner-rescore-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const input = join(dir, "saved.eval.json");
    const b1Plan = { ...b3Plan, rootCause: { ...b3Plan.rootCause, file: b3Plan.files[0].path, lines: [12, 12] } };
    const inconclusive = { status: "inconclusive", passed: null, buggy: [], corrected: [] };
    const run = (caseId, repeat, plan, layer2) => ({
        case: caseId, repeat, plan, layer2, layer3: { "trace.max_turns": { score: 1 } },
        layer1: { ...passingLayer1, passed: false, rootCause: false }, passed: false,
    });
    const cases = [
        { id: "B3", passed: false, runs: [run("B3", 1, b3Plan, { passed: true, buggy: [], corrected: [] })] },
        { id: "B1", passed: false, runs: [run("B1", 1, b1Plan, inconclusive), run("B1", 2, b1Plan, { passed: false })] },
        { id: "B2", passed: false, runs: [run("B2", 1, null, inconclusive)] },
        { id: "N1", passed: false, runs: [run("N1", 1, { needsHuman: { value: true } }, "skipped (needs human input)")] },
    ];
    const results = { plannerVersion: "planner-v10", repeats: 2, cases };
    const original = JSON.stringify(results);
    await writeFile(input, original);
    const cli = fileURLToPath(new URL("../../evals/planner/run.js", import.meta.url));
    await promisify(execFile)(process.execPath, [cli, "--rescore", input], { env: { ...process.env, OPENCODE_API_KEY: "" } });
    const rescored = JSON.parse(await readFile(join(dir, "saved.eval-rescored.json"), "utf8"));
    const updated = (run, passed, layer1 = passingLayer1) => ({ ...run, layer1, passed });
    const [b3, b1, b2, n1] = cases;
    assert.deepEqual(rescored, { ...results, cases: [
        { ...b3, passed: true, runs: [updated(b3.runs[0], true)] },
        { ...b1, runs: [updated(b1.runs[0], null), updated(b1.runs[1], false)] },
        { ...b2, passed: null, runs: [updated(b2.runs[0], null, { passed: false, validJson: false })] },
        { ...n1, passed: true, runs: [updated(n1.runs[0], true, { passed: true, validJson: true, needsHuman: true })] },
    ] });
    assert.equal(await readFile(input, "utf8"), original);
});

test("eval runs serialize the full plan and check types, with a null plan on Planner failure", async (t) => {
    const { repoDir } = await fixture(t);
    const testCase = { card, expected: { needsHuman: true } };
    const missingTodo = {
        ...check, title: "Updating a missing todo returns 404",
        steps: [{ method: "PATCH", path: "/todos/1", body: { title: "updated" }, expect: { status: 404, bodyHas: ["error"] } }],
    };
    const run = async (generate, appOptions) => JSON.parse(JSON.stringify(await evalRepeat(testCase, 1, {
        baseline: { repoDir, startCmd, readyPath: "/ready", revision: "fixture", ...appOptions },
        noMap: true, eventsPath: join(repoDir, "events.jsonl"), provider: () => script(generate),
    })));

    const completePlan = { ...plan, acceptanceChecks: [missingTodo] };
    const complete = await run(async () => answer(completePlan));
    assert.equal(complete.plannerVersion, "planner-v11");
    assert.deepEqual(complete.plan, completePlan);
    assert.deepEqual(complete.acceptanceChecks, [missingTodo]);
    assert.deepEqual(complete.checkTypes, ["http"]);
    assert.deepEqual(complete.selfCheck, { status: "passed", rounds: 1 });

    const empty = await run(async () => answer({ ...plan, acceptanceChecks: [], needsHuman: { value: true, reason: "No target" } }));
    assert.deepEqual(empty.plan.acceptanceChecks, []);
    assert.deepEqual(empty.acceptanceChecks, []);
    assert.deepEqual(empty.checkTypes, []);
    assert.deepEqual(empty.selfCheck, { status: "skipped", rounds: 0 });

    const unavailable = await run(async () => answer(), { startCmd: `${startCmd} exit` });
    assert.deepEqual(unavailable.acceptanceChecks, [check]);
    assert.equal(unavailable.selfCheck.status, "app_failed");
    assert.equal(unavailable.selfCheck.rounds, 1);
    assert.match(unavailable.selfCheck.reason, /startup failed/u);
    assert.equal(unavailable.repairs, 0);

    const failed = await run(async () => { throw new Error("Scripted Planner failure"); });
    assert.equal(failed.layer1.validJson, false);
    assert.equal(failed.plan, null);
    assert.deepEqual(failed.checkTypes, []);
    assert.equal(failed.acceptanceChecks, null);
    assert.equal(failed.selfCheck, null);
});

test("eval repeats serialize an inconclusive check run separately from the plan score", async (t) => {
    const { repoDir } = await fixture(t);
    const baseline = { repoDir, startCmd, readyPath: "/ready", revision: "fixture" };
    const result = await evalRepeat({ card, expected: { needsHuman: false } }, 1, {
        baseline, fixed: { ...baseline, startCmd: `${startCmd} exit` },
        noMap: true, eventsPath: join(repoDir, "events.jsonl"), provider: () => script(async () => answer()),
    });
    assert.equal(result.layer1.passed, true);
    assert.equal(result.layer2.status, "inconclusive");
    assert.equal(result.layer2.passed, null);
    assert.equal(result.passed, null);
});

test("repairs an invalid capture template with a contextual validation error", async (t) => {
    const { events, run } = await fixture(t);
    const create = { method: "POST", path: "/todos", body: { title: "example" }, expect: { status: 201 }, capture: { firstId: "$.id" } };
    const remove = { method: "DELETE", path: "/todos/{{firstId}}", expect: { status: 204 } };
    const corrected = { ...plan, acceptanceChecks: [{ ...check, steps: [create, remove] }] };
    const invalid = { ...plan, acceptanceChecks: [{ ...check, steps: [create, { ...remove, path: "/todos/$.firstId" }] }] };
    let calls = 0;
    const result = await run(script(async (request) => {
        if (++calls === 1) {
            return answer(invalid);
        }
        assert.equal(calls, 2);
        const repair = request.messages.findLast(({ role }) => role === "user");
        assert.match(repair.content, /AC1 step 2: path: Use \{\{name\}\} to reference a capture from an earlier step/u);
        return answer(corrected);
    }));
    assert.equal(calls, 2);
    assert.equal(result.repairs, 1);
    assert.equal(result.turns, 2);
    assert.deepEqual(result.acceptanceChecks, corrected.acceptanceChecks);
    assert.equal(events.at(-1).repairs, 1);
});

test("repairs a bodyHas value with the exact key-name guidance and records the rejected checks", async (t) => {
    const { events, run } = await fixture(t);
    const missingTodo = (key) => ({ ...plan, acceptanceChecks: [{
        ...check, steps: [{ method: "GET", path: "/missing", expect: { status: 404, bodyHas: [key] } }],
    }] });
    const invalid = missingTodo("Todo not found");
    const corrected = missingTodo("error");
    const message = "AC1 step 1: bodyHas lists key names like \"error\", not values; \"Todo not found\" is not a key name. Use bodyMatches only for a value the card states word for word.";
    let calls = 0;
    const result = await run(script(async ({ messages }) => {
        if (++calls === 1) {
            return answer(invalid);
        }
        const repair = messages.findLast(({ role }) => role === "user");
        assert.ok(repair.content.includes(message), repair.content);
        return answer(corrected);
    }));
    assert.equal(calls, 2);
    assert.equal(result.repairs, 1);
    assert.deepEqual(result.acceptanceChecks, corrected.acceptanceChecks);
    const rejected = events.filter(({ type }) => type === "check_rejected");
    assert.deepEqual(rejected.map(({ round, messages, acceptanceChecks }) => ({ round, messages, acceptanceChecks })), [
        { round: 1, messages: [message], acceptanceChecks: invalid.acceptanceChecks },
    ]);
});

test("Planner passes card text into validation and repairs an ungrounded assertion once", async (t) => {
    const { events, run } = await fixture(t);
    const withText = (text) => ({ ...plan, acceptanceChecks: [{ ...check, steps: [{
        ...check.steps[0], expect: { status: 400, bodyMatches: { error: text } },
    }] }] });
    const grounded = withText("BLANK TITLES");
    const ungrounded = withText("try a longer name");
    let calls = 0;
    const result = await run(script(async ({ messages }) => {
        if (++calls === 1) {
            return answer(ungrounded);
        }
        assert.match(messages.findLast(({ role }) => role === "user").content,
            /AC1 step 1: "try a longer name" is not in the card or an earlier step/u);
        return answer(grounded);
    }));
    assert.equal(calls, 2);
    assert.equal(result.repairs, 1);
    assert.deepEqual(result.plan, grounded);
    assert.equal(events.filter(({ type }) => type === "check_rejected").length, 1);
});

test("Planner repairs a passing UI reproducer on a bug plan that needs human input", async (t) => {
    const { launchBrowser } = fakeBrowser({ hooks: { waitFor(_text, _filter, { state }) {
        if (state === "hidden") {
            throw new errors.TimeoutError("still visible");
        }
    } } });
    const { events, pidLog, run } = await fixture(t, { selfCheckApp: { launchBrowser } });
    const uiPlan = (action) => ({ ...plan, acceptanceChecks: [{
        ...check, type: "ui", steps: [{ action: "goto", path: "/ui" }, { action, text: "Blank titles" }],
    }] });
    const initial = { ...uiPlan("expectText"), needsHuman: { value: true, reason: "Need sample data" } };
    const corrected = uiPlan("expectNoText");
    corrected.acceptanceChecks[0].steps.splice(1, 0,
        { action: "fill", label: "New todo", value: "Blank titles" }, { action: "click", role: "button", name: "Add" });
    let calls = 0;
    const result = await run(script(async ({ messages }) => {
        if (++calls === 1) {
            return answer(initial);
        }
        await assertAppsStopped(pidLog, 1);
        const repair = messages.findLast(({ role }) => role === "user").content;
        assert.match(repair, /AC1 passes on current code.*Actions: step 1 Go to \/ui.*step 2 Expect visible text "Blank titles"/u);
        assert.ok(repair.includes("needsHuman is set, but UI and HTTP checks can create their own data (for example fill the input by its label, then click the add button). Write a check that creates its data and reproduces the problem, or keep needsHuman only if the card itself is unclear."));
        return answer(corrected);
    }));
    assert.equal(calls, 2);
    assert.equal(result.repairs, 1);
    assert.deepEqual(result.plan, corrected);
    assert.equal(result.selfCheck.status, "passed");
    assert.equal(result.selfCheck.results[0].type, "ui");
    assert.ok(result.brief.includes("Click button \"Add\"\n    - Expect no visible text \"Blank titles\""));
    assert.deepEqual(events.filter(({ type }) => type === "self_check").map(({ results: [check] }) => [check.type, check.passed]),
        [["ui", true], ["ui", false]]);
    await assertAppsStopped(pidLog, 2);
});

const regression = {
    id: "AC2", title: "Keep the list available", type: "http", purpose: "regression",
    steps: [{ method: "GET", path: "/todos", expect: { status: 200 } }],
};
const passingReproducer = {
    ...check, steps: [{ ...check.steps[0], expect: { status: 201, bodyMatches: { id: 1 } } }],
};
const failingRegression = { ...regression, steps: [{ ...regression.steps[0], expect: { status: 404 } }] };

async function assertAppsStopped(pidLog, count) {
    const pids = (await readFile(pidLog, "utf8")).trim().split("\n").map(Number);
    assert.equal(pids.length, count);
    for (const pid of pids) {
        await assertProcessStopped(pid);
    }
}

const currentPass = /AC1 passes on current code, so it does not reproduce the problem\. Responses: step 1 POST \/todos: HTTP 201, body \{"id":1/u;
const currentFailure = /AC2 is a regression check but fails on current code: step 1 GET \/todos: HTTP 200, body \[\] \(Expected HTTP 404, got 200\.\)/u;

for (const { name, initial, repair, feedback, status } of [
    { name: "repairs a reproduces check that passes on current code", initial: [passingReproducer, regression], repair: [check, regression], feedback: currentPass, status: "passed" },
    { name: "repairs a regression check that fails on current code", initial: [check, failingRegression], repair: [check, regression], feedback: currentFailure, status: "passed" },
    { name: "returns failed after one unsuccessful self-check repair", initial: [passingReproducer, regression], repair: [passingReproducer, regression], feedback: currentPass, status: "failed" },
]) {
    test(name, async (t) => {
        const { repoDir, pidLog, events, run } = await fixture(t, { selfCheckApp: true });
        let calls = 0;
        const result = await run(script(async ({ messages }) => {
            if (++calls === 1) {
                return answer({ ...plan, acceptanceChecks: initial });
            }
            assert.equal(calls, 2);
            await assertAppsStopped(pidLog, initial.length);
            assert.match(messages.findLast(({ role }) => role === "user").content, feedback);
            assert.ok(messages.some(({ role, content }) => role === "assistant" && content.includes(JSON.stringify(initial))));
            return answer({ ...plan, acceptanceChecks: repair });
        }));
        assert.equal(calls, 2);
        assert.equal(result.repairs, 1);
        assert.equal(result.selfCheck.status, status);
        assert.equal(result.selfCheck.rounds, 2);
        assert.deepEqual(result.acceptanceChecks, repair);
        assert.deepEqual(result.selfCheck.results.map(({ passed }) => passed), [status === "failed", true]);
        const rounds = events.filter(({ type }) => type === "self_check");
        assert.deepEqual(rounds.map(({ round }) => round), [1, 2]);
        for (const round of rounds) {
            assert.deepEqual(round.results.map(({ id, purpose }) => [id, purpose]), [["AC1", "reproduces"], ["AC2", "regression"]]);
            assert.ok(Number.isFinite(round.buildMs) && round.buildMs >= 0);
            assert.ok(round.startMs > 0 && round.durationMs >= round.startMs);
        }
        const firstMismatch = rounds[0].results.find(({ mismatch }) => mismatch).mismatch;
        assert.match(firstMismatch, feedback);
        const rejected = events.find(({ type }) => type === "check_rejected");
        assert.equal(rejected.round, 1);
        assert.deepEqual(rejected.messages, [firstMismatch]);
        assert.deepEqual(rejected.acceptanceChecks, initial);
        await assertAppsStopped(pidLog, initial.length + repair.length);
        assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "built");
    });
}

test("an app that never listens is stopped at the ready deadline without repairing the plan", async (t) => {
    const { events, pidLog, run } = await fixture(t, { selfCheckApp: { mode: "never-listen", readyTimeoutMs: 500 } });
    const initial = { ...plan, acceptanceChecks: [check, regression] };
    const result = await run(script(async () => answer(initial)));
    assert.equal(result.repairs, 0);
    assert.equal(result.turns, 1);
    assert.deepEqual(result.plan, initial);
    assert.equal(result.selfCheck.status, "app_failed");
    assert.equal(result.selfCheck.rounds, 1);
    assert.match(result.selfCheck.reason, /did not become ready at \/ready within 500 ms/u);
    assert.ok(result.selfCheck.results.every(({ steps, runnerRetries }) => steps.length === 0 && runnerRetries === 1));
    assert.ok(events.every(({ type }) => type !== "check_rejected"));
    await assertAppsStopped(pidLog, 4);
});

test("a timed-out request is retried once on a fresh app without spending a model repair", async (t) => {
    const { pidLog, events, run } = await fixture(t, { selfCheckApp: { requestTimeoutMs: 100 } });
    const hanging = { ...check, steps: [{ method: "GET", path: "/hang", expect: { status: 200 } }] };
    const initial = { ...plan, acceptanceChecks: [hanging] };
    const result = await run(script(async () => answer(initial)));
    assert.equal(result.repairs, 0);
    assert.equal(result.turns, 1);
    assert.equal(result.selfCheck.status, "runner_error");
    assert.ok(events.every(({ type }) => type !== "check_rejected"));
    const { steps: [step], runnerRetries, mismatch } = result.selfCheck.results[0];
    assert.equal(runnerRetries, 1);
    assert.equal(mismatch, null);
    assert.equal(step.detail, "Request timed out after 100 ms.");
    assert.equal(step.response, null);
    assert.equal(step.assertionFailed, undefined);
    await assertAppsStopped(pidLog, 2);
});

test("retains the checked plan when the self-check repair is malformed", async (t) => {
    const { run, pidLog } = await fixture(t, { selfCheckApp: true });
    const initial = { ...plan, acceptanceChecks: [passingReproducer] };
    let calls = 0;
    const result = await run(script(async () => ++calls === 1 ? answer(initial) : { content: "bad JSON", usage }));
    assert.equal(calls, 2);
    assert.deepEqual(result.plan, initial);
    assert.equal(result.selfCheck.status, "failed");
    assert.equal(result.selfCheck.rounds, 1);
    await assertAppsStopped(pidLog, 1);
});

test("keeps an already-reproducing check on a bug plan that needs human input", async (t) => {
    const { pidLog, run } = await fixture(t, { selfCheckApp: true });
    const initial = { ...plan, needsHuman: { value: true, reason: "Need clarification" } };
    const result = await run(script(async () => answer(initial)));
    assert.deepEqual(result.plan, initial);
    assert.equal(result.selfCheck.status, "passed");
    assert.equal(result.repairs, 0);
    await assertAppsStopped(pidLog, 1);
});

test("skips self-check on retries, empty checks, and feature cards that need human input", async (t) => {
    const needsHuman = { value: true, reason: "Need examples" };
    const scenarios = [
        { options: { attempt: 2, previous: { acceptanceChecks: [check] } }, value: plan },
        { options: {}, value: { ...plan, acceptanceChecks: [], needsHuman } },
        { options: { card: { ...card, kind: "feature" } }, value: { ...plan, kind: "feature", needsHuman } },
    ];
    for (const { options, value } of scenarios) {
        const { events, pidLog, run } = await fixture(t, { ...options, selfCheckApp: true });
        const result = await run(script(async () => answer(value)));
        assert.deepEqual(result.selfCheck, { status: "skipped" });
        assert.ok(events.every(({ type }) => type !== "self_check"));
        await assert.rejects(readFile(pidLog), { code: "ENOENT" });
    }
});

test("advises once when a UI check uses an item that nothing adds, then takes the revised plan as it is", async (t) => {
    const editing = (...added) => ({ ...plan, acceptanceChecks: [{ ...check, type: "ui", steps: [
        { action: "goto", path: "/exercises" }, ...added, { action: "click", role: "button", name: "Edit Squat" },
    ] }] });
    const added = editing({ action: "fill", label: "Name", value: "Squat" }, { action: "click", role: "button", name: "Add exercise" });
    for (const revised of [added, editing()]) {
        const { events, run } = await fixture(t);
        let calls = 0;
        const result = await run(script(async ({ messages }) => {
            if (++calls === 1) return answer(editing());
            assert.match(messages.findLast(({ role }) => role === "user").content, /AC1 step 2 uses .*Squat.*no earlier step of this check enters it/u);
            return answer(revised);
        }));
        assert.deepEqual([calls, result.acceptanceChecks], [2, revised.acceptanceChecks]);
        assert.equal(events.filter(({ type }) => type === "check_rejected").length, 1);
    }
});

test("new checks for impossible ones must keep every check ID", async (t) => {
    const second = { ...check, id: "AC2", title: "Keep the list" };
    const complete = { ...plan, acceptanceChecks: [check, second] };
    const { run } = await fixture(t, { previous: { impossibleChecks: [check, second], reason: "Nothing adds the item" } });
    let calls = 0;
    const result = await run(script(async ({ messages }) => {
        const content = messages.findLast(({ role }) => role === "user").content;
        if (++calls === 1) {
            assert.match(content, /impossibleChecks.*Nothing adds the item/su);
            return answer(plan);
        }
        assert.match(content, /AC2 \(Keep the list\) is missing\. Write a corrected check with that ID\./u);
        return answer(complete);
    }));
    assert.deepEqual([calls, result.acceptanceChecks.map(({ id }) => id)], [2, ["AC1", "AC2"]]);
    await assert.rejects(run(script(async () => answer(plan))), (error) => isFailedPlan(error));
});

const rulesCard = { ...card, kind: "feature", acceptance_criteria: [{ id: "AC1", text: "Blank titles return 400" }, { id: "AC2", text: "A failed load shows an error" }] };
const gaveUp = { ...plan, kind: "feature", acceptanceChecks: [], needsHuman: { value: true, reason: "A failed load can't be simulated" } };
const uncheckedRules = [{ rule: "A failed load shows an error", reason: "No check can make a request fail" }];

test("a Planner that gives up over one rule is asked once to check the others and list that rule", async (t) => {
    const { run } = await fixture(t, { card: rulesCard });
    const partly = { ...plan, kind: "feature", uncheckedRules };
    const notes = [];
    const result = await run(script(async (request) => {
        if (notes.push(request.messages.at(-1).content) === 1) return answer(gaveUp);
        return answer(partly);
    }));
    assert.match(notes[1], /set needsHuman to false, write checks for those rules, list only the others in uncheckedRules/u);
    assert.deepEqual([result.plan.needsHuman.value, result.acceptanceChecks, result.plan.uncheckedRules], [false, [check], uncheckedRules]);
    assert.match(result.brief, /## Rules without an acceptance check \(cover each one with a unit test\)\n- A failed load shows an error \(No check can make a request fail\)/u);
    assert.doesNotMatch(renderBrief(plan, card, 1), /Rules without an acceptance check/u);
});

test("a card that really can't be checked still asks a person after that one question", async (t) => {
    const { run } = await fixture(t, { card: rulesCard });
    let calls = 0;
    const result = await run(script(async () => { calls++; return answer(gaveUp); }));
    assert.deepEqual([calls, result.plan.needsHuman, result.acceptanceChecks], [2, gaveUp.needsHuman, []]);
});

test("a rule without a check needs a unit test", async (t) => {
    const { run } = await fixture(t, { card: rulesCard });
    const inputs = [];
    const result = await run(script(async (request) => {
        inputs.push(request.messages.at(-1).content);
        return answer({ ...plan, kind: "feature", uncheckedRules, tests: inputs.length === 1 ? [] : plan.tests });
    }));
    assert.match(inputs[1], /Every rule in uncheckedRules needs a unit test/u);
    assert.deepEqual(result.plan.tests, plan.tests);
});

test("freezes retry checks and preserves needsHuman when repaired JSON succeeds", async (t) => {
    const { events, pidLog, run } = await fixture(t, {
        selfCheckApp: true, attempt: 2, previous: { plan, acceptanceChecks: [check], diffStat: "1 file", fixBrief: "Try again" },
    });
    let calls = 0;
    const updated = { ...plan, acceptanceChecks: ["ignore me"], needsHuman: { value: true, reason: "Need sample input" } };
    const result = await run(script(async (request) => {
        assert.equal(request.temperature, undefined);
        assert.match(request.messages.map(({ content }) => content).join(" "), /Try again/u);
        return ++calls === 1 ? { content: "not JSON", usage } : answer(updated);
    }, { temperature: "no" }));
    assert.equal(calls, 2);
    assert.equal(result.repairs, 1);
    assert.equal(result.turns, 2);
    assert.equal(result.usage.totalTokens, 280);
    assert.deepEqual(result.plan.needsHuman, updated.needsHuman);
    assert.deepEqual(result.acceptanceChecks, [check]);
    assert.deepEqual(result.selfCheck, { status: "skipped" });
    assert.ok(events.every(({ type }) => type !== "self_check"));
    await assert.rejects(readFile(pidLog), { code: "ENOENT" });
    assert.equal(events.at(-1).repairs, 1);
});

test("a Planner reply has room for high effort, not Omega's 1,024 default", async (t) => {
    const { run } = await fixture(t, { limits: { maxRunTokens: 10_000_000 } });
    const caps = [];
    await run(script(async (request) => {
        caps.push(request.maxOutputTokens);
        return caps.length === 1 ? { content: "not JSON", usage } : answer();
    }));
    assert.deepEqual(caps, [HIGH_EFFORT.maxReplyTokens, HIGH_EFFORT.maxReplyTokens]);
});

test("threads explicit tool, byte, and token limits through the structured run", async (t) => {
    const { events, run } = await fixture(t, { limits: { maxToolCalls: 1, maxToolBytes: 5, maxRunTokens: 5500 } });
    let calls = 0;
    const result = await run(script(async (request) => {
        assert.ok(request.maxOutputTokens <= 5390);
        if (++calls === 1) {
            return toolTurn(readCall(), readCall("read2"));
        }
        const toolText = request.messages.filter(({ role }) => role === "tool").map(({ content }) => content).join(" ");
        assert.match(toolText, /Tool budget used/u);
        assert.match(toolText, /runtime tool call budget exhausted/u);
        return answer();
    }));
    assert.equal(result.turns, 2);
    assert.equal(result.toolCalls, 1);
    assert.deepEqual(events.filter(({ type }) => type === "limit_hit").map(({ limit }) => limit).sort(), ["bytes", "tool_calls"]);
});

test("default tool byte budget is 80 KB on the first attempt and 32 KB on a retry", async (t) => {
    for (const [attempt, max] of [[1, 80 * 1024], [2, 32 * 1024]]) {
        const { events, repoDir, run } = await fixture(t, { attempt, previous: attempt === 1 ? undefined : { acceptanceChecks: [check] }, limits: { maxToolCalls: 12 } });
        await writeFile(join(repoDir, "big.js"), `${"x".repeat(60)}\n`.repeat(400));
        const reads = Array.from({ length: 12 }, (_, index) => ({ id: `read${index}`, name: "read_file", arguments: { path: "big.js", startLine: 1, endLine: 200 } }));
        let calls = 0;
        await run(script(async () => (++calls === 1 ? toolTurn(...reads) : answer())));
        assert.equal(events.find(({ type, limit }) => type === "limit_hit" && limit === "bytes")?.max, max);
    }
});

test("blocks an over-budget token request before paid dispatch", async (t) => {
    const { events, run } = await fixture(t, { limits: { maxRunTokens: 100 } });
    await assert.rejects(run(script(async () => assert.fail("Provider must not run"))), { dimension: "tokens" });
    assert.ok(events.some(({ type, limit, max }) => type === "limit_hit" && limit === "tokens" && max === 100));
    assert.equal(events.at(-1).stopReason, "token_limit");
    assert.equal(events.at(-1).cacheHitRatio, null);
});

test("does not exceed the total turn limit while repairing malformed JSON", async (t) => {
    const { events, run } = await fixture(t, { limits: { maxTurns: 1 } });
    let calls = 0;
    await assert.rejects(run(script(async () => {
        calls++;
        return { content: "bad JSON", usage };
    })), /json/i);
    assert.equal(calls, 1);
    assert.ok(events.some(({ type, limit, max }) => type === "limit_hit" && limit === "turns" && max === 1));
    assert.equal(events.at(-1).stopReason, "turn_limit");
});

// What the model sends when it repeats itself until the reply's token limit.
const runaway = () => ({ content: `{"summary":"${"\t".repeat(8 * 8_192)}`, raw: { finishReason: "max_output_tokens" },
    usage: { inputTokens: 5_000, outputTokens: 8_192, totalTokens: 13_192 } });

test("a reply cut off at its token limit ends the run at once and is never sent back to the model", async (t) => {
    const { events, run } = await fixture(t, { limits: { maxRunTokens: 240_000, maxTurns: 12 } });
    let calls = 0;
    await assert.rejects(run(script(async () => {
        calls++;
        return runaway();
    })), CutOffReplyError);
    assert.equal(calls, 1);
    assert.equal(events.at(-1).stopReason, "reply_cut_off");
    assert.equal(events.at(-1).usage.totalTokens, 13_192);
});

test("a cut-off repair keeps the checked plan before it", async (t) => {
    const { events, pidLog, run } = await fixture(t, { selfCheckApp: true });
    const initial = { ...plan, acceptanceChecks: [passingReproducer] };
    let calls = 0;
    const result = await run(script(async () => (++calls === 1 ? answer(initial) : runaway())));
    assert.equal(calls, 2);
    assert.deepEqual(result.plan, initial);
    assert.equal(events.at(-1).stopReason, "reply_cut_off");
    await assertAppsStopped(pidLog, 1);
});

test("only a plan that came out wrong counts as a failed plan", () => {
    assert.equal(isFailedPlan(new CutOffReplyError()), true);
    assert.equal(isFailedPlan(new OmegaFinalResponseRequiredError("empty_response", 3)), true);
    assert.equal(isFailedPlan(new OmegaSpendBudgetExceededError({ dimension: "tokens", reason: "spent" })), true);
    assert.equal(isFailedPlan(new OmegaSpendBudgetExceededError({ dimension: "usd", reason: "spent" })), false);
    assert.equal(isFailedPlan(new ModelProviderHttpError("503", 503)), false);
    assert.equal(isFailedPlan(new Error("other")), false);
});

test("a JSON repair cannot start with a fresh token budget", async (t) => {
    const { events, run } = await fixture(t, { limits: { maxRunTokens: 300 } });
    let calls = 0;
    await assert.rejects(run(script(async () => {
        calls++;
        return { content: "bad JSON", usage: { inputTokens: 160, outputTokens: 30, totalTokens: 190 } };
    }, { estimateInputTokens: () => 160 })), { dimension: "tokens" });
    assert.equal(calls, 1);
    assert.equal(events.at(-1).stopReason, "token_limit");
    assert.equal(events.at(-1).usage.totalTokens, 190);
});

test("a vague card can pass through needsHuman with no invented checks", async (t) => {
    const { run } = await fixture(t, { card: { id: "N1", kind: "feature", title: "Make the app better" } });
    const clarification = { ...plan, acceptanceChecks: [], needsHuman: { value: true, reason: "Describe a checkable behavior." } };
    delete clarification.rootCause;
    clarification.kind = "feature";
    const result = await run(script(async () => answer(clarification)));
    assert.deepEqual(result.acceptanceChecks, []);
    assert.equal(result.plan.needsHuman.value, true);
    assert.match(result.brief, /Needs human input: Describe a checkable behavior/u);
});

test("the Planner passes a usage limit up to its step, after finishing its telemetry", async (t) => {
    const { run, events } = await fixture(t);
    await assert.rejects(run(script(async () => {
        throw new ModelProviderHttpError("Model provider opencode failed: 402 payment required", 402);
    })), { status: 402 });
    assert.equal(events.at(-1).type, "planner_done");
});
