import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prepareApp, withApp } from "../lib/checks/app-runner.js";
import { COMMAND_LIMITS_MS } from "../lib/run-shell.js";
import { runHttpCheck } from "../lib/checks/http-runner.js";
import { runChecks } from "../lib/checks/index.js";
import { validateChecks, validateRunnableChecks } from "../lib/checks/schema.js";
import { runSelfCheck } from "../lib/checks/self-check.js";
import { scoreChecks } from "../../evals/planner/scoring.js";
import { assertProcessStopped } from "./fixtures/assert-process-stopped.js";

const startCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(fileURLToPath(new URL("./fixtures/check-app.js", import.meta.url)))}`;
const app = { startCmd, readyPath: "/ready" };
const check = (steps, id = "AC1", purpose = "reproduces") => ({ id, title: "Check app behavior", type: "http", purpose, steps });
const get = (path, expect = { status: 200 }) => ({ method: "GET", path, expect });
const post = { method: "POST", path: "/todos", body: { title: "example" }, expect: { status: 201, bodyHas: ["id"] }, capture: { id: "$.id" } };
const createTodo = (body, capture = {}, expect = { status: 201 }) => ({ method: "POST", path: "/todos", body, expect, capture });
const projectCapture = { projectId: "$.todo.projectId" };

test("executes status, bodyHas, nested capture substitution, exact JSON, and unique ID assertions", async () => {
    const steps = [
        get("/todos", { status: 200, bodyArrayUniqueBy: "id" }),
        post,
        { method: "PATCH", path: "/todos/{{id}}", body: { copy: ["{{id}}", "todo-{{id}}", null] }, expect: { status: 200, bodyEquals: { copy: [1, "todo-1", null] } } },
        { ...get("/todos", { status: 200, bodyArrayUniqueBy: "id" }), capture: { title: "$[0].title" } },
        { method: "PATCH", path: "/todos/{{id}}", body: { title: "{{title}}" }, expect: { status: 200, bodyEquals: { title: "example" } } },
        get("/redirect", { status: 302 }),
    ];
    assert.equal(validateRunnableChecks([check(steps)]).valid, true);
    const result = await withApp(app, (base) => runHttpCheck(check(steps), base));
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.equal(result.steps.length, steps.length);
    assert.deepEqual(result.steps[2].request, { method: "PATCH", path: "/todos/1", body: { copy: [1, "todo-1", null] } });
    assert.equal(result.steps[2].response.status, 200);
});

test("deterministic failures cover missing keys, wrong bodies, status, non-unique IDs, and unavailable captures", async () => {
    await withApp(app, async (base) => {
        const cases = [
            [get("/missing"), /Expected HTTP 200/u],
            [get("/missing", { status: 404, bodyHas: ["id"] }), /have key id/u],
            [get("/missing", { status: 404, bodyEquals: {} }), /exactly match/u],
            [get("/duplicate", { status: 200, bodyArrayUniqueBy: "id" }), /unique id/u],
            [get("/ready", { status: 200, bodyArrayUniqueBy: "id" }), /JSON array/u],
            [{ ...get("/ready"), capture: { id: "missing" } }, /Could not capture/u],
            [get("/todos/{{id}}"), /No capture/u],
            [get("//example.invalid"), /only request the local app/u],
        ];
        for (const [step, detail] of cases) {
            const outcome = await runHttpCheck(check([step, get("/ready")]), base);
            assert.equal(outcome.passed, false);
            assert.equal(outcome.steps.length, 1);
            assert.match(outcome.steps[0].detail, detail);
        }
    });
});

test("bodyHas on a list needs at least one item and the keys in every item", async () => {
    const listed = (body, ...bodyHas) => check([{ method: "PATCH", path: "/todos/1", body, expect: { status: 200, bodyHas } }]);
    const loans = [
        { id: 2, bookId: 2, borrower: "Mina", lentOn: "2027-01-11", returnedOn: null, bookTitle: "Loan Check Second Book" },
        { id: 1, bookId: 1, borrower: "Asha", lentOn: "2027-01-10", returnedOn: null, bookTitle: "Loan Check First Book" },
    ];
    const { bookTitle, ...untitled } = loans[1];
    const inEvery = (key, rest) => `Expected the JSON body to have key ${key} in every item, but ${rest}`;
    const cases = [
        [listed(loans, "bookTitle"), null],
        [listed(loans, "id", "returnedOn"), null],
        [listed([loans[0], untitled], "bookTitle"), inEvery("bookTitle", "item 2 of 2 doesn't have it.")],
        [listed([untitled, loans[0]], "id", "bookTitle"), inEvery("bookTitle", "item 1 of 2 doesn't have it.")],
        [listed([], "bookTitle"), inEvery("bookTitle", "the list is empty.")],
        [listed([null], "bookTitle"), inEvery("bookTitle", "item 1 of 1 doesn't have it.")],
        [listed(["text"], "length"), inEvery("length", "item 1 of 1 doesn't have it.")],
        [listed([[bookTitle]], "length"), inEvery("length", "item 1 of 1 doesn't have it.")],
        [listed({ loans }, "loans"), null],
        [listed({ loans }, "bookTitle"), "Expected the JSON body to have key bookTitle."],
    ];
    await withApp(app, async (base) => {
        for (const [suite, detail] of cases) {
            assert.equal(validateRunnableChecks([suite]).valid, true);
            const result = await runHttpCheck(suite, base);
            assert.equal(result.passed, detail === null, JSON.stringify(result));
            assert.equal(result.steps[0].detail, detail ?? "Matched expectations.");
            assert.equal(result.steps[0].assertionFailed, detail === null ? undefined : true);
        }
    });
});

test("bodyMatches allows extra object keys, requires equal array lengths and order, and does not coerce primitives", async () => {
    const body = { todo: { title: "example", done: false, id: 1 }, items: [{ id: 1, extra: true }, null, 2] };
    const cases = [
        [body, { todo: { done: false }, items: [{ id: 1 }, null, 2] }, true],
        [body, { todo: { done: 0 } }, false],
        [body, { todo: { missing: null } }, false],
        [body, { items: [{ id: 1 }, null] }, false],
        [body, { items: [{ id: 1 }, null, 2, 3] }, false],
        [body, { items: [{ id: 1 }, 2, null] }, false],
        [body, { items: {} }, false],
        ["ok", "ok", true],
        [1, "1", false],
        [null, null, true],
        [[], [], true],
    ];
    await withApp(app, async (base) => {
        for (const [body, bodyMatches, passed] of cases) {
            const step = { method: "PATCH", path: "/todos/1", body, expect: { status: 200, bodyMatches } };
            assert.equal(validateRunnableChecks([check([step])]).valid, true);
            const result = await runHttpCheck(check([step]), base);
            assert.equal(result.passed, passed, JSON.stringify(result));
        }
        const nonJson = await runHttpCheck(check([get("/redirect", { status: 302, bodyMatches: null })]), base);
        assert.equal(nonJson.passed, false);
        assert.match(nonJson.steps[0].detail, /bodyMatches/u);
    });
});

// An API that keeps names and lists them as CSV, or as whatever `list` makes of them.
const csvOf = (names) => ["name,group", ...names.map((name) => `${name},back`), ""].join("\n");
async function csvApi(t, list = (names) => csvOf(names.toSorted((a, b) => a.localeCompare(b))), type = "text/csv; charset=utf-8") {
    const names = [];
    const server = createServer(async (request, response) => {
        if (request.method === "GET") return response.writeHead(200, { "content-type": type }).end(list(names));
        names.push(JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString()).name);
        return response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: names.length, name: names.at(-1) }));
    });
    t.after(() => server.close());
    await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    return `http://127.0.0.1:${server.address().port}`;
}

const csvCard = { title: "Download the exercises as CSV", acceptance_criteria: [{ id: "AC1", text: "GET /api/items.csv returns 200 with content type text/csv. The first line is name,group, then a line for each item in group back, ordered by name." }] };
const addItem = (name) => ({ method: "POST", path: "/api/items", body: { name }, expect: { status: 201 }, capture: { added: "$.name" } });
const csvCheck = check([addItem("Zulu"), addItem("Alpha"),
    get("/api/items.csv", { status: 200, contentType: "text/csv", textHas: ["name,group\nAlpha,back\nZulu,back\n", "{{added}},back"] })]);

test("textHas and contentType check a text answer, line order included", async (t) => {
    assert.deepEqual(validateChecks([csvCheck], csvCard), { valid: true, errors: [] });
    const passed = await runHttpCheck(csvCheck, await csvApi(t));
    assert.equal(passed.passed, true, JSON.stringify(passed));

    const cases = [
        [await csvApi(t, csvOf), String.raw`Expected the answer's text to have "name,group\nAlpha,back\nZulu,back\n", but it is "name,group\nZulu,back\nAlpha,back\n".`],
        [await csvApi(t, csvOf, "text/html"), "Expected content type text/csv, got text/html."],
    ];
    for (const [base, detail] of cases) {
        const failed = await runHttpCheck(csvCheck, base);
        assert.deepEqual([failed.passed, failed.steps.at(-1).assertionFailed, failed.steps.at(-1).detail], [false, true, detail]);
    }
});

test("a JSON check on a text answer says what came back", async (t) => {
    const base = await csvApi(t);
    for (const expect of [{ bodyHas: ["name"] }, { bodyMatches: "name,group" }, { bodyEquals: {} }, { bodyArrayUniqueBy: "id" }]) {
        const result = await runHttpCheck(check([get("/api/items.csv", { status: 200, ...expect })]), base);
        assert.equal(result.steps[0].detail, String.raw`Expected a JSON body for ${Object.keys(expect)[0]}, but the answer is text/csv: "name,group\n"`);
    }
    const noKeys = await runHttpCheck(check([get("/api/items.csv", { status: 200, bodyHas: [] })]), base);
    assert.equal(noKeys.passed, true);
});

test("a new plan can't read text with bodyMatches, or invent words or a content type for a text answer", () => {
    const messages = (expect, card = csvCard) => validateChecks([check([addItem("Zulu"), get("/api/items.csv", { status: 200, ...expect })])], card).errors.map(({ message }) => message);
    assert.deepEqual(messages({ bodyMatches: "name,group" }), ["AC1 step 2: bodyMatches reads only JSON. If the answer is plain text or CSV, list pieces of it in textHas instead."]);
    assert.deepEqual(messages({ contentType: "text/plain" }), ['AC1 step 2: content type "text/plain" is not in the card; leave contentType out.']);
    assert.deepEqual(messages({ textHas: ["Zulu,back,12,true\n", "- Zulu: 3 item\n"] }), []);
    assert.match(messages({ textHas: ["{\"error\":\"Name is first\"}"] })[0], /^AC1 step 2: "(?:error|Name is first)" is not in the card/u);
    assert.match(messages({ textHas: ["name is first"] })[0], /^AC1 step 2: "name is first" is not in the card/u);
    assert.deepEqual(messages({ textHas: ["Zulu,shoulders\n"] }), ['AC1 step 2: "shoulders" is not in the card or an earlier step; assert status and key names instead, or only text the card states.']);
    assert.deepEqual(messages({ textHas: ["{{missing}},back"] }), ["AC1 step 2: {{missing}} was not captured by an earlier step."]);
    assert.equal(validateRunnableChecks([check([get("/api/items.csv", { status: 200, bodyMatches: "name,group" })])]).valid, true);
});

test("fills earlier captures into bodyMatches and bodyEquals placeholders, keeping numbers inside arrays of objects", async () => {
    const steps = [
        createTodo({ title: "Review plan", projectId: 1 }, projectCapture),
        get("/todos", { status: 200, bodyMatches: [{ title: "Review plan", projectId: "{{projectId}}" }] }),
        createTodo({ title: "Review plan", projectId: 1 }, {}, { status: 201, bodyEquals: { id: 1, todo: { title: "Review plan", projectId: "{{projectId}}" } } }),
    ];
    assert.equal(validateChecks([check(steps)]).valid, true);
    await withApp(app, async (base) => {
        const result = await runHttpCheck(check(steps), base);
        assert.equal(result.passed, true, JSON.stringify(result));
        assert.equal(result.steps.length, steps.length);
    });
});

test("a to-do from another project fails bodyMatches and bodyEquals placeholders", async () => {
    const otherProjectMatches = [
        createTodo({ title: "Review plan", projectId: 1 }, projectCapture),
        createTodo({ title: "Review plan", projectId: 2 }),
        get("/todos", { status: 200, bodyMatches: [{ title: "Review plan", projectId: "{{projectId}}" }] }),
    ];
    const otherProjectEquals = [
        createTodo({ title: "Review plan", projectId: 1 }, projectCapture),
        createTodo({ title: "Review plan", projectId: 2 }, {}, { status: 201, bodyEquals: { id: 1, todo: { title: "Review plan", projectId: "{{projectId}}" } } }),
    ];
    await withApp(app, async (base) => {
        for (const [steps, detail] of [
            [otherProjectMatches, "JSON body did not match bodyMatches."],
            [otherProjectEquals, "JSON body did not exactly match bodyEquals."],
        ]) {
            const result = await runHttpCheck(check(steps), base);
            assert.equal(result.passed, false);
            assert.equal(result.error, undefined);
            assert.equal(result.steps.at(-1).assertionFailed, true);
            assert.equal(result.steps.at(-1).detail, detail);
        }
    });
});

test("keeps captured JSON types, so number 1 does not match string \"1\"", async () => {
    const numberCapture = [
        createTodo({ title: "Review plan", projectId: 1 }, projectCapture),
        createTodo({ title: "Review plan", projectId: "1" }),
        get("/todos", { status: 200, bodyMatches: [{ projectId: "{{projectId}}" }] }),
    ];
    const stringCapture = [
        createTodo({ title: "Review plan", projectId: "1" }, projectCapture),
        createTodo({ title: "Review plan", projectId: 1 }),
        get("/todos", { status: 200, bodyMatches: [{ projectId: "{{projectId}}" }] }),
    ];
    await withApp(app, async (base) => {
        for (const steps of [numberCapture, stringCapture]) {
            const result = await runHttpCheck(check(steps), base);
            assert.equal(result.passed, false, JSON.stringify(result));
            assert.equal(result.steps.at(-1).assertionFailed, true);
        }
    });
});

test("turns a placeholder inside longer text into a string", async () => {
    const plan = [
        createTodo({ title: "Project 1 plan", projectId: 1 }, projectCapture),
        get("/todos", { status: 200, bodyMatches: [{ title: "Project {{projectId}} plan" }] }),
        createTodo({ title: "Project 1 plan", projectId: 1 }, {}, { status: 201, bodyEquals: { id: 1, todo: { title: "Project {{projectId}} plan", projectId: "{{projectId}}" } } }),
    ];
    const otherPlan = [
        createTodo({ title: "Project 1 plan", projectId: 1 }, projectCapture),
        createTodo({ title: "Project 2 plan", projectId: 2 }),
        get("/todos", { status: 200, bodyMatches: [{ title: "Project {{projectId}} plan" }] }),
    ];
    await withApp(app, async (base) => {
        const result = await runHttpCheck(check(plan), base);
        assert.equal(result.passed, true, JSON.stringify(result));
        const mismatch = await runHttpCheck(check(otherPlan), base);
        assert.equal(mismatch.passed, false);
        assert.equal(mismatch.steps.at(-1).assertionFailed, true);
    });
});

test("uses falsy captures (empty string, 0, false, null) as their JSON values", async () => {
    const captures = { title: "$.todo.title", count: "$.todo.count", done: "$.todo.done", note: "$.todo.note" };
    const create = createTodo({ title: "", count: 0, done: false, note: null }, captures);
    const steps = [create, get("/todos", { status: 200, bodyMatches: [{ title: "{{title}}", count: "{{count}}", done: "{{done}}", note: "{{note}}" }] })];
    const falseIsNotZero = [create, get("/todos", { status: 200, bodyMatches: [{ count: "{{done}}" }] })];
    await withApp(app, async (base) => {
        const result = await runHttpCheck(check(steps), base);
        assert.equal(result.passed, true, JSON.stringify(result));
        const wrong = await runHttpCheck(check(falseIsNotZero), base);
        assert.equal(wrong.passed, false);
        assert.equal(wrong.steps.at(-1).assertionFailed, true);
    });
});

test("does not show a step's own capture to its expect", async () => {
    const own = createTodo({ title: "Review plan", projectId: 1 }, projectCapture, { status: 201, bodyMatches: { todo: { projectId: "{{projectId}}" } } });
    const earlier = [
        createTodo({ title: "Review plan", projectId: 2 }, projectCapture),
        createTodo({ title: "Review plan", projectId: 1 }, projectCapture, { status: 201, bodyMatches: { todo: { projectId: "{{projectId}}" } } }),
    ];
    await withApp(app, async (base) => {
        const result = await runHttpCheck(check([own]), base);
        assert.equal(result.passed, false);
        assert.equal(result.error, undefined);
        assert.equal(result.steps.length, 1);
        assert.equal(result.steps[0].detail, "No capture named projectId.");
        assert.deepEqual(result.steps[0].response, { status: 201, json: { id: 1, todo: { title: "Review plan", projectId: 1 } } });
        assert.equal(result.steps[0].assertionFailed, undefined);
        const outcome = await runHttpCheck(check(earlier), base);
        assert.equal(outcome.steps.at(-1).assertionFailed, true);
        assert.equal(outcome.steps.at(-1).detail, "JSON body did not match bodyMatches.");
    });
});

test("a placeholder with no earlier capture fails the step, keeps its response, and stops the check", async () => {
    const steps = [get("/todos", { status: 200, bodyMatches: [{ projectId: "{{projectId}}" }] }), get("/ready")];
    await withApp(app, async (base) => {
        const result = await runHttpCheck(check(steps), base);
        assert.equal(result.passed, false);
        assert.equal(result.error, undefined);
        assert.equal(result.steps.length, 1);
        assert.equal(result.steps[0].detail, "No capture named projectId.");
        assert.deepEqual(result.steps[0].response, { status: 200, json: [] });
        assert.equal(result.steps[0].assertionFailed, undefined);
        assert.equal(result.steps[0].runnerError, undefined);
    });
});

test("leaves checks unchanged, so later attempts fill placeholders from their own captures", async () => {
    const latest = check([
        { ...get("/todos"), capture: { projectId: "$[0].projectId" } },
        get("/todos", { status: 200, bodyMatches: [{ projectId: "{{projectId}}" }] }),
    ]);
    const original = structuredClone(latest);
    await withApp(app, async (base) => {
        for (const projectId of [1, 2, 1]) {
            const created = await runHttpCheck(check([createTodo({ title: "Review plan", projectId })]), base);
            assert.equal(created.passed, true, JSON.stringify(created));
            const first = await runHttpCheck(latest, base);
            assert.equal(first.passed, true, JSON.stringify(first));
            assert.deepEqual(await runHttpCheck(latest, base), first);
        }
    });
    assert.deepEqual(latest, original);
});

test("keeps absent body expectations absent and compares an explicit null as null", async () => {
    const create = createTodo({ title: "Review plan", projectId: 1 }, projectCapture);
    await withApp(app, async (base) => {
        const absent = await runHttpCheck(check([create, get("/todos", { status: 200 })]), base);
        assert.equal(absent.passed, true, JSON.stringify(absent));
        const nullMatches = await runHttpCheck(check([create, get("/todos", { status: 200, bodyMatches: null })]), base);
        assert.equal(nullMatches.passed, false);
        assert.equal(nullMatches.steps.at(-1).detail, "JSON body did not match bodyMatches.");
        const nullEquals = await runHttpCheck(check([create, createTodo({ title: "Review plan", projectId: 1 }, {}, { status: 201, bodyEquals: null })]), base);
        assert.equal(nullEquals.passed, false);
        assert.equal(nullEquals.steps.at(-1).detail, "JSON body did not exactly match bodyEquals.");
    });
});

test("requires a supported purpose on every check and at least one reproduces check", () => {
    const reproduces = check([get("/ready")]);
    const regression = check([get("/pid")], "AC2", "regression");
    const missing = { ...regression };
    delete missing.purpose;
    assert.equal(validateChecks([reproduces, regression]).valid, true);
    for (const checks of [[regression], [reproduces, missing], [reproduces, { ...regression, purpose: "other" }]]) {
        assert.equal(validateChecks(checks).valid, false);
    }
});

test("schema rejects mismatched steps, external paths, repeat IDs, unknown fields, invalid captures, and empty checks", async () => {
    const valid = check([get("/ready")]);
    for (const checks of [[], [valid, valid], [{ ...valid, type: "ui" }], [{ ...valid, other: true }],
        [check([])], [check([get("https://example.invalid")])], [check([get("/\\example.invalid")])],
        [check([{ ...get("/ready"), capture: { id: "$.invalid.*" } }])], [check([get("/ready", { status: "200" })])]]) {
        assert.equal(validateChecks(checks).valid, false, JSON.stringify(checks));
    }
    await assert.rejects(runChecks([], app), /Invalid acceptance checks/u);
});

test("schema reports the check and step for invalid path and body templates", () => {
    const cases = [
        [get("/todos/${id}"), /path: Use \{\{name\}\}/u],
        [get("/todos/$.id"), /path: Use \{\{name\}\}/u],
        [get("$.id"), /path: Use \{\{name\}\}/u],
        [{ ...post, body: "$.id" }, /body: Use \{\{name\}\}/u],
        [{ ...post, body: { nested: [{ title: "todo-${id}" }] } }, /body: Use \{\{name\}\}/u],
        [get("/todos/{{id}}/items/{{missing}}"), /path: \{\{missing\}\} was not captured/u],
        [{ ...post, body: [{ nested: "{{missing}}" }] }, /body: \{\{missing\}\} was not captured/u],
    ];
    for (const [step, detail] of cases) {
        const result = validateChecks([check([post, step], "AC2")]);
        assert.equal(result.valid, false);
        assert.match(result.errors[0].message, /^AC2 step 2:/u);
        assert.match(result.errors[0].message, detail);
    }
});

test("bodyHas only accepts top-level JSON key names", () => {
    const withKeys = (...bodyHas) => [check([get("/ready"), get("/missing", { status: 404, bodyHas })], "AC2")];
    assert.equal(validateChecks(withKeys("error", "_error-2")).valid, true);
    for (const item of ["Todo not found", "todo.error", "error\n", "", "2error"]) {
        const result = validateChecks(withKeys("error", item));
        assert.equal(result.valid, false);
        assert.deepEqual(result.errors, [{
            path: "$[0].steps[1].expect.bodyHas[1]",
            message: `AC2 step 2: bodyHas lists key names like "error", not values; "${item}" is not a key name. Use bodyMatches only for a value the card states word for word.`,
        }]);
    }
    assert.equal(validateChecks(withKeys(12)).valid, false);
});

test("schema only accepts captures from earlier steps in the same check", () => {
    const remove = { method: "DELETE", path: "/todos/{{id}}", expect: { status: 204 } };
    assert.equal(validateChecks([check([post, remove])]).valid, true);
    for (const checks of [
        [check([remove, post])],
        [check([{ ...post, body: "{{id}}" }])],
        [check([post], "AC2"), check([remove])],
    ]) {
        const result = validateChecks(checks);
        assert.equal(result.valid, false);
        assert.match(result.errors[0].message, /^AC1 step 1: .*\{\{id\}\} was not captured by an earlier step/u);
    }
});

test("grounds nested HTTP string assertions in the card or earlier request bodies and paths", () => {
    const card = { title: "The ERROR is visible", description: "Show the Valid State" };
    const previous = { ...post, path: "/save/draft", body: { nested: ["Quoted \"title\""] } };
    const step = get("/result", { status: 200, bodyMatches: { items: ["error", "valid state", true, 42, null] },
        bodyEquals: { fields: ["quoted \"TITLE\"", "DRAFT"] } });
    assert.equal(validateChecks([check([previous, step])], card).valid, true);

    const value = "invented message";
    const rejection = `AC1 step 1: "${value}" is not in the card or an earlier step; assert status and key names instead, or only text the card states.`;
    const invented = { ...post, body: value, expect: { status: 200, bodyMatches: [value], bodyEquals: { nested: [value] } } };
    assert.deepEqual(validateChecks([check([invented, { ...previous, body: value }])], card).errors, [
        { path: "$[0].steps[0].expect.bodyMatches[0]", message: rejection },
        { path: "$[0].steps[0].expect.bodyEquals.nested[0]", message: rejection },
    ]);
    assert.equal(validateChecks([check([previous], "AC2"), check([step])], card).valid, false);
});

// A notes API that keeps text up to the limit and refuses anything longer. GET answers with the length of q.
async function notesApi(t, limit) {
    const server = createServer(async (request, response) => {
        const send = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
        if (request.method === "GET") {
            return send(200, { length: new URL(request.url, "https://local.invalid").searchParams.get("q").length });
        }
        const { note } = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString());
        return note.length > limit ? send(400, { error: "Note must be 500 characters or fewer" }) : send(200, { note });
    });
    t.after(() => server.close());
    await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    return `http://127.0.0.1:${server.address().port}`;
}

const patchNote = (note, expect) => ({ method: "PATCH", path: "/notes/1", body: { note }, expect });

test("a repeat reaches the app at its exact length, on both sides of a limit", async (t) => {
    const refused = { status: 400, bodyMatches: { error: "Note must be 500 characters or fewer" } };
    const card = { title: "Save a note", description: "Server only", acceptance_criteria: [{ id: "AC1", text: "A note of 501 characters returns 400 with error \"Note must be 500 characters or fewer\", and one of 500 is saved." }] };
    const suite = check([
        patchNote("{{repeat:a:501}}", refused),
        patchNote("{{repeat:a:500}}", { status: 200, bodyMatches: { note: "{{repeat:a:500}}" } }),
        patchNote("{{repeat:ab:250}}c", refused),
        get("/search?q=x{{repeat:a:9}}", { status: 200, bodyEquals: { length: 10 } }),
    ]);
    assert.deepEqual(validateChecks([suite], card), { valid: true, errors: [] });
    const result = await runHttpCheck(suite, await notesApi(t, 500));
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.deepEqual(result.steps.slice(0, 3).map(({ request }) => request.body.note.length), [501, 500, 501]);

    const lenient = await runHttpCheck(suite, await notesApi(t, 501));
    assert.deepEqual([lenient.passed, lenient.steps.length, lenient.steps[0].detail], [false, 1, "Expected HTTP 400, got 200."]);
    const strict = await runHttpCheck(suite, await notesApi(t, 499));
    assert.deepEqual([strict.passed, strict.steps.length, strict.steps[1].detail], [false, 2, "Expected HTTP 200, got 400."]);
});

test("rejects a malformed or oversized repeat before a check runs", () => {
    const how = "Write long text as {{repeat:a:501}}: the characters to repeat, without spaces, then how many times.";
    const cases = [
        ["{{repeat:a}}", how], ["{{repeat:a:0}}", how], ["{{repeat:a:many}}", how], ["{{repeat:a b:5}}", how],
        ["{{ repeat:a:5 }}", how], ["{{repeat:a:5}", how], ["{{repeat:a:5}} {{repeat::5}}", how],
        ["{{repeat:ab:50001}}", "A {{repeat}} can make at most 100000 characters."],
        ["{{repeat:ab:50000}}", null], ["{{repeat:a:1}} repeat: a", null],
    ];
    for (const [note, message] of cases) {
        const errors = message === null ? [] : [{ path: "$[0].steps[0].body.note", message: `AC1 step 1: ${message}` }];
        assert.deepEqual(validateRunnableChecks([check([patchNote(note, { status: 200 })])]), { valid: message === null, errors }, note);
    }
    const ui = { ...check([{ action: "fill", label: "Note", value: "{{repeat:a}}" }]), type: "ui" };
    assert.equal(validateRunnableChecks([ui]).errors[0].message, `AC1 step 1: ${how}`);
});

test("a new plan can't type long filler or expect a repeat that was never sent, but saved checks with filler still run", () => {
    const typed = check([patchNote("a".repeat(480), { status: 400 })]);
    assert.equal(validateChecks([typed]).errors[0].message,
        "AC1 step 1: \"a\" is typed 480 times in a row; write {{repeat:a:480}} instead, with the exact number the card needs.");
    assert.equal(validateRunnableChecks([typed]).valid, true);
    assert.equal(validateChecks([check([patchNote("a".repeat(59), { status: 400 })])]).valid, true);

    const expected = { status: 200, bodyMatches: { note: "{{repeat:a:500}}" } };
    const [error] = validateChecks([check([patchNote("{{repeat:a:499}}", expected)])]).errors;
    assert.equal(error.message, "AC1 step 1: {{repeat:a:500}} is not sent by this step or an earlier one.");
    assert.equal(validateChecks([check([patchNote("{{repeat:a:500}}", { status: 200 }), get("/notes/1", expected)])]).valid, true);
});

test("grounds HTTP string assertions in the card's acceptance criteria", () => {
    const suite = [check([get("/result", { status: 409, bodyMatches: { error: "Book is already lent" } })])];
    const criteria = [{ id: "AC1", text: "Returns 404" }, { id: "AC2", text: "Lending it again returns 409 with error \"Book is already lent\"." }];
    assert.equal(validateChecks(suite, { title: "Lend a book", acceptance_criteria: criteria }).valid, true);
    for (const acceptance_criteria of [undefined, null, [], criteria.slice(0, 1)]) {
        const { errors } = validateChecks(suite, { title: "Lend a book", acceptance_criteria });
        assert.match(errors[0].message, /^AC1 step 1: "Book is already lent" is not in the card/u);
    }
});

test("grounds only the text left after removing earlier captures from HTTP assertions", () => {
    const setup = [
        { ...post, path: "/items" },
        { ...post, path: "/items", capture: { secondId: "$.id" } },
    ];
    const assertion = get("/result", { status: 200,
        bodyMatches: { ids: ["{{secondId}}", "{{id}} {{secondId}}{{id}}"] },
        bodyEquals: { title: "Todo {{id}}" },
    });
    const checks = [check([...setup, assertion])];
    assert.equal(validateChecks(checks, { title: "Todo" }).valid, true);
    assert.deepEqual(validateChecks(checks).errors, [{
        path: "$[0].steps[2].expect.bodyEquals.title",
        message: "AC1 step 3: \"Todo\" is not in the card or an earlier step; assert status and key names instead, or only text the card states.",
    }]);
});

test("rejects an uncaptured HTTP assertion placeholder even if stated in the card", () => {
    const assertion = get("/result", { status: 200, bodyMatches: "{{id}}" });
    for (const checks of [
        [check([assertion])],
        [check([{ ...assertion, capture: post.capture }])],
        [check([assertion, post])],
        [check([post], "AC2"), check([assertion])],
    ]) {
        const result = validateChecks(checks, { title: "{{id}}" });
        assert.equal(result.valid, false);
        assert.match(result.errors[0].message, /^AC1 step 1: \{\{id\}\} was not captured by an earlier step\.$/u);
    }
});

test("the app's build gets neither the OpenCode key nor the OpenAI key", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-env-"));
    const names = ["OPENCODE_API_KEY", "OPENAI_API_KEY"];
    const previous = names.map((name) => [name, process.env[name]]);
    t.after(async () => {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        await rm(repoDir, { recursive: true, force: true });
    });
    for (const name of names) process.env[name] = "fake-key-for-testing";
    await prepareApp({ repoDir, revision: "env", buildCmd: "env > build-env" });
    assert.doesNotMatch(await readFile(join(repoDir, "build-env"), "utf8"), /OPENCODE_API_KEY|OPENAI_API_KEY|fake-key-for-testing/u);
});

test("builds once per revision, starts with fresh state for each check, and stops the process", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-app-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const config = { ...app, repoDir, revision: "one", installCmd: "printf i >> build.log", buildCmd: "printf b >> build.log" };
    const checks = [check([get("/todos", { status: 200, bodyArrayUniqueBy: "id" }), post]), check([get("/todos"), get("/pid")], "AC2")];
    const result = await runChecks(checks, config);
    assert.ok(result.every(({ passed }) => passed));
    assert.deepEqual(result[1].steps[0].response.json, []);
    const { pid, ppid } = result[1].steps[1].response.json;
    assert.equal(ppid, process.pid);
    await assertProcessStopped(pid);
    await prepareApp(config);
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ib");
    await prepareApp({ ...config, revision: "two" });
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ibib");
    const failedBuild = { ...config, buildCmd: "exit 9" };
    await assert.rejects(prepareApp(failedBuild), /failed \(9\)/u);
    const failedChecks = await runChecks(checks, failedBuild);
    assert.ok(failedChecks.every(({ passed, steps, error }) => !passed && steps.length === 0 && error.includes("failed (9)")));
});

test("app preparation reuses installs across revisions and reinstalls when dependencies are stale", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-deps-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const lock = join(repoDir, "package-lock.json");
    const config = { repoDir, revision: "one", installCmd: "mkdir -p node_modules && printf i >> build.log", buildCmd: "printf b >> build.log" };
    await writeFile(lock, '{"lockfileVersion":3}\n');
    await prepareApp(config);
    const next = { ...config, revision: "two" };
    await prepareApp(next);
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ibb");

    await writeFile(lock, '{"lockfileVersion":3,"packages":{}}\n');
    await prepareApp(next);
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ibbib");

    await rm(join(repoDir, "node_modules"), { recursive: true });
    await prepareApp(next);
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ibbibib");
});

test("HTTP self-check explains fresh state for missing data but not an ordinary status mismatch", async () => {
    const checks = [
        check([get("/todos", { status: 404 })]),
        check([get("/todos/1")], "AC2", "regression"),
        check([get("/todos", { status: 200, bodyMatches: [{ id: 1 }] })], "AC3", "regression"),
        check([get("/ready", { status: 200, bodyHas: ["id"] })], "AC4", "regression"),
        check([{ ...get("/todos"), capture: { id: "$[0].id" } }], "AC5"),
        check([get("/ready", { status: 201 })], "AC6", "regression"),
    ];
    const { report, errors } = await runSelfCheck(checks, { appConfig: app }, 1, () => {});
    assert.deepEqual(errors, report.results.slice(1).map(({ mismatch }) => mismatch));
    assert.deepEqual(errors.map((message) => message.endsWith("Note: each check starts on a fresh app with no data.")),
        [true, true, true, true, false]);
});

test("readiness failures do not execute checks, and callback failures still stop the app", async () => {
    const bad = { ...app, startCmd: `${startCmd} exit` };
    const [result] = await runChecks([check([get("/ready")])], bad);
    assert.equal(result.passed, false);
    assert.deepEqual(result.steps, []);
    assert.match(result.error, /exited before it was ready \(code=4, signal=null/u);
    assert.match(result.error, /startup failed/u);
    await assert.rejects(withApp({ ...app, startCmd: `${startCmd} unready`, readyTimeoutMs: 80 }, () => assert.fail()), /did not become ready/u);
    await assert.rejects(withApp({ ...app, readyPath: "//example.invalid" }, () => assert.fail()), /local app/u);
    let pid;
    await assert.rejects(withApp(app, async (base) => {
        ({ pid } = await (await fetch(`${base}/pid`)).json());
        throw new Error("assertion interrupted");
    }), /assertion interrupted/u);
    await assertProcessStopped(pid);
});

for (const recovered of [true, false]) {
    const mode = recovered ? "exit-after-listen-once" : "exit-after-listen";
    test(`retries a clean exit after listen: ${mode}`, async (t) => {
        const repoDir = await mkdtemp(join(tmpdir(), "planner-app-"));
        t.after(() => rm(repoDir, { recursive: true, force: true }));
        const config = { ...app, repoDir, startCmd: `${startCmd} ${mode} starts.log` };
        const [result] = await runChecks([check([get("/pid")])], config);
        const starts = (await readFile(join(repoDir, "starts.log"), "utf8")).trim().split("\n")
            .map((line) => line.split(" ").map(Number));
        assert.equal(starts.length, 2);
        const [[firstPid, firstPort], [secondPid, secondPort]] = starts;
        assert.notEqual(firstPort, secondPort);
        assert.notEqual(firstPid, secondPid);
        assert.equal(result.startRetries, 1);
        assert.equal(result.passed, recovered);
        if (recovered) {
            assert.equal(result.steps[0].response.json.pid, secondPid);
            assert.equal(result.error, undefined);
        } else {
            assert.deepEqual(result.steps, []);
            assert.ok(result.error.includes(`code=0, signal=null, pid=${secondPid}, port=${secondPort},`));
            assert.match(result.error, /, \d+ ms since spawn\): /u);
            assert.ok(result.error.includes(`Fixture listening on port ${secondPort}`));
            assert.ok(result.error.includes("Fixture exiting before readiness"));
        }
        await assertProcessStopped(firstPid);
        await assertProcessStopped(secondPid);
    });
}

test("reports invalid start commands and failed spawns without waiting for an exit", async () => {
    for (const startCmd of ["", "\"\"", "node \"unfinished", "node trailing\\"]) {
        await assert.rejects(withApp({ ...app, startCmd }, () => assert.fail()), /valid quoting and escapes/u);
    }
    await assert.rejects(withApp({ ...app, startCmd: "./no-such-app" }, () => assert.fail()), /spawn .* ENOENT/u);
});

test("the check app refuses a PID log outside the OS temp directory", async () => {
    const outside = dirname(await realpath(tmpdir()));
    const config = { ...app, startCmd: `${startCmd} record-pids ${JSON.stringify(outside)}` };
    await assert.rejects(withApp(config, () => assert.fail()), (error) => {
        assert.match(error.message, /^App exited before it was ready \(code=1,/u);
        assert.ok(error.message.includes("Refusing PID log: Path is outside the OS temp directory."));
        return true;
    });
});

test("allows two seconds for SIGTERM before killing an uncooperative app", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-app-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const pidFile = "pid log $PORT.txt";
    const config = { ...app, repoDir, startCmd: `${startCmd} ignore-term '${pidFile}'` };
    let stopping;
    const { pid } = await withApp(config, async (base) => {
        const ids = await (await fetch(`${base}/pid`)).json();
        stopping = performance.now();
        return ids;
    });
    assert.ok(performance.now() - stopping >= 1_950, "SIGKILL was sent before the grace period ended");
    assert.equal(await readFile(join(repoDir, pidFile), "utf8"), `${pid}\nSIGTERM\n`);
    await assertProcessStopped(pid);
});

test("self-check and eval retry an HTTP runner error without rerunning successful checks", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-app-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const checks = [check([get("/hang-body", { status: 404 })]), check([get("/pid")], "AC2", "regression")];
    const config = { ...app, repoDir, requestTimeoutMs: 100 };
    const { report, errors } = await runSelfCheck(checks, { appConfig: { ...config, startCmd: `${startCmd} hang-body-once self.log` } }, 1, () => {});
    assert.equal(report.status, "passed");
    assert.deepEqual(errors, []);
    assert.equal(report.results[0].runnerRetries, 1);
    assert.equal(report.results[1].runnerRetries, undefined);
    const result = await scoreChecks({ expected: { needsHuman: false } }, checks,
        { ...config, startCmd: `${startCmd} hang-body-once eval.log` }, { ...config, startCmd: `${startCmd} fixed-hang-body` });
    assert.equal(result.passed, true);
    assert.equal(result.buggy[0].runnerRetries, 1);
    assert.equal(result.buggy[0].steps.at(-1).assertionFailed, true);
    for (const name of ["self.log", "eval.log"]) {
        const pids = (await readFile(join(repoDir, name), "utf8")).trim().split("\n").map(Number);
        assert.equal(pids.length, 3);
        await Promise.all(pids.map(assertProcessStopped));
    }
});

test("eval HTTP scoring marks an exhausted response-body timeout inconclusive", async () => {
    const checks = [check([get("/pid"), get("/hang-body", { status: 404 })])];
    const config = { ...app, requestTimeoutMs: 100 };
    const { status, passed, buggy, corrected } = await scoreChecks({ expected: { needsHuman: false } }, checks, config, config);
    assert.equal(status, "inconclusive");
    assert.equal(passed, null);
    for (const [{ steps: [first, stalled], runnerRetries, error }] of [buggy, corrected]) {
        assert.equal(runnerRetries, 1);
        assert.equal(error, "Request timed out after 100 ms.");
        assert.equal(stalled.detail, "Request timed out after 100 ms.");
        assert.equal(stalled.passed, false);
        assert.equal(stalled.assertionFailed, undefined);
        await assertProcessStopped(first.response.json.pid);
    }
});

test("eval HTTP scoring requires each purpose to match on baseline and every check to pass on the reference", async () => {
    const testCase = { expected: { needsHuman: false } };
    const reproduces = check([get("/ready", { status: 503 })]);
    const regression = check([get("/pid")], "AC2", "regression");
    const checks = [reproduces, regression];
    const fixed = { ...app, startCmd: `${startCmd} unready`, readyPath: "/pid" };
    const result = await scoreChecks(testCase, checks, app, fixed);
    assert.equal(result.passed, true);
    assert.equal(result.buggy[0].steps[0].response.status, 200);
    assert.equal(result.corrected[0].steps[0].response.status, 503);
    assert.ok(result.buggy[1].passed && result.corrected[1].passed);
    for (const extra of [
        { ...regression, purpose: "reproduces" },
        { ...regression, steps: [get("/ready", { status: 503 })] },
        { ...regression, steps: [get("/ready", { status: 200 })] },
    ]) {
        assert.equal((await scoreChecks(testCase, [reproduces, extra], app, fixed)).passed, false);
    }
    assert.equal((await scoreChecks(testCase, [regression])).passed, false);
    assert.equal((await scoreChecks(testCase, checks, fixed, fixed)).passed, false);
    const unavailable = await scoreChecks(testCase, checks, { ...app, startCmd: `${startCmd} exit` }, fixed);
    assert.equal(unavailable.passed, null);
    assert.equal(unavailable.status, "inconclusive");
    assert.equal(unavailable.buggy[0].runnerRetries, 1);
    assert.equal((await scoreChecks(testCase, [])).passed, false);
    assert.equal(await scoreChecks({ expected: { needsHuman: true } }), "skipped (needs human input)");
});

test("a build that runs past its limit fails with the stop line, and nothing it started keeps running", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-build-limit-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const buildCmd = "echo $$ > build.pid; exec sleep 300";
    await assert.rejects(prepareApp({ repoDir, revision: "slow-build", buildCmd, limits: { ...COMMAND_LIMITS_MS, build: 200 } }),
        /failed \(Stopped after 200 ms: the command did not finish\.\)/u);
    await assertProcessStopped(Number(await readFile(join(repoDir, "build.pid"), "utf8")));
});

test("an install that runs past its limit fails with the stop line", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-install-limit-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    await assert.rejects(prepareApp({ repoDir, revision: "slow-install", installCmd: "exec sleep 300", limits: { ...COMMAND_LIMITS_MS, install: 200 } }),
        /failed \(Stopped after 200 ms: the command did not finish\.\)/u);
});
