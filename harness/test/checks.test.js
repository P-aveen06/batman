import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prepareApp, withApp } from "../lib/checks/app-runner.js";
import { runHttpCheck } from "../lib/checks/http-runner.js";
import { runChecks } from "../lib/checks/index.js";
import { validateChecks } from "../lib/checks/schema.js";
import { scoreChecks } from "../../evals/planner/scoring.js";

const startCmd = `node ${JSON.stringify(fileURLToPath(new URL("./fixtures/check-app.js", import.meta.url)))}`;
const app = { startCmd, readyPath: "/ready" };
const check = (steps, id = "AC1", purpose = "reproduces") => ({ id, title: "Check app behavior", type: "http", purpose, steps });
const get = (path, expect = { status: 200 }) => ({ method: "GET", path, expect });
const post = { method: "POST", path: "/todos", body: { title: "example" }, expect: { status: 201, bodyHas: ["id"] }, capture: { id: "$.id" } };

test("executes status, bodyHas, nested capture substitution, exact JSON, and unique ID assertions", async () => {
    const steps = [
        get("/todos", { status: 200, bodyArrayUniqueBy: "id" }),
        post,
        { method: "PATCH", path: "/todos/{{id}}", body: { copy: ["{{id}}", "todo-{{id}}", null] }, expect: { status: 200, bodyEquals: { copy: [1, "todo-1", null] } } },
        { ...get("/todos", { status: 200, bodyArrayUniqueBy: "id" }), capture: { title: "$[0].title" } },
        { method: "PATCH", path: "/todos/{{id}}", body: { title: "{{title}}" }, expect: { status: 200, bodyEquals: { title: "example" } } },
        get("/redirect", { status: 302 }),
    ];
    assert.equal(validateChecks([check(steps)]).valid, true);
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
            assert.equal(validateChecks([check([step])]).valid, true);
            const result = await runHttpCheck(check([step]), base);
            assert.equal(result.passed, passed, JSON.stringify(result));
        }
        const nonJson = await runHttpCheck(check([get("/redirect", { status: 302, bodyMatches: null })]), base);
        assert.equal(nonJson.passed, false);
        assert.match(nonJson.steps[0].detail, /bodyMatches/u);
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

test("schema rejects UI, external paths, repeat IDs, unknown fields, invalid captures, and empty checks", async () => {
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

test("builds once per revision, starts with fresh state for each check, and stops the process", async (t) => {
    const repoDir = await mkdtemp(join(tmpdir(), "planner-app-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const config = { ...app, repoDir, revision: "one", installCmd: "printf i >> build.log", buildCmd: "printf b >> build.log" };
    const checks = [check([get("/todos", { status: 200, bodyArrayUniqueBy: "id" }), post]), check([get("/todos"), get("/pid")], "AC2")];
    const result = await runChecks(checks, config);
    assert.ok(result.every(({ passed }) => passed));
    assert.deepEqual(result[1].steps[0].response.json, []);
    assert.throws(() => process.kill(result[1].steps[1].response.json.pid, 0), { code: "ESRCH" });
    await prepareApp(config);
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ib");
    await prepareApp({ ...config, revision: "two" });
    assert.equal(await readFile(join(repoDir, "build.log"), "utf8"), "ibib");
    const failedBuild = { ...config, buildCmd: "exit 9" };
    await assert.rejects(prepareApp(failedBuild), /failed \(9\)/u);
    const failedChecks = await runChecks(checks, failedBuild);
    assert.ok(failedChecks.every(({ passed, steps, error }) => !passed && steps.length === 0 && error.includes("failed (9)")));
});

test("readiness failures do not execute checks, and callback failures still stop the app", async () => {
    const bad = { ...app, startCmd: `${startCmd} exit` };
    const [result] = await runChecks([check([get("/ready")])], bad);
    assert.equal(result.passed, false);
    assert.deepEqual(result.steps, []);
    assert.match(result.error, /exited before it was ready \(4\)/u);
    assert.match(result.error, /startup failed/u);
    await assert.rejects(withApp({ ...app, startCmd: `${startCmd} unready`, readyTimeoutMs: 80 }, () => assert.fail()), /did not become ready/u);
    await assert.rejects(withApp({ ...app, readyPath: "//example.invalid" }, () => assert.fail()), /local app/u);
    let pid;
    await assert.rejects(withApp(app, async (base) => {
        ({ pid } = await (await fetch(`${base}/pid`)).json());
        throw new Error("assertion interrupted");
    }), /assertion interrupted/u);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("eval HTTP scoring treats stalled response bodies as runner errors, not reproduction", async () => {
    const checks = [check([get("/pid"), get("/hang-body", { status: 404 })])];
    const config = { ...app, startCmd: `exec ${startCmd}`, requestTimeoutMs: 100 };
    const { passed, buggy, corrected } = await scoreChecks({ expected: { needsHuman: false } }, checks, config, config);
    assert.equal(passed, false);
    for (const [{ steps: [first, stalled] }] of [buggy, corrected]) {
        assert.equal(stalled.detail, "Request timed out after 100 ms.");
        assert.equal(stalled.passed, false);
        assert.equal(stalled.assertionFailed, undefined);
        assert.throws(() => process.kill(first.response.json.pid, 0), { code: "ESRCH" });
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
    assert.equal((await scoreChecks(testCase, checks, { ...app, startCmd: `${startCmd} exit` }, fixed)).passed, false);
    assert.equal((await scoreChecks(testCase, [])).passed, false);
    assert.equal(await scoreChecks({ ...testCase, requires: "ui" }), "skipped (ui runner not built)");
    assert.equal(await scoreChecks({ expected: { needsHuman: true } }), "skipped (needs human input)");
});
