import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { errors } from "playwright";
import { matchesBaseline, runChecks } from "../lib/checks/index.js";
import { missingItemAdvice, validateChecks } from "../lib/checks/schema.js";
import { runSelfCheck } from "../lib/checks/self-check.js";
import { runUiCheck } from "../lib/checks/ui-runner.js";
import { fakeBrowser } from "./fixtures/fake-browser.js";

const startCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(fileURLToPath(new URL("./fixtures/check-app.js", import.meta.url)))}`;
const app = { startCmd, readyPath: "/ready" };
const ui = (steps, id = "AC1") => ({ id, title: "UI behavior", type: "ui", purpose: "reproduces", steps });
const go = { action: "goto", path: "/ui" };
const fill = { action: "fill", label: "New todo", value: "Draft report" };
const click = { action: "click", role: "button", name: "Add" };
const expectText = { action: "expectText", text: fill.value };
const expectNoText = { action: "expectNoText", text: fill.value };
const reload = { action: "reload" };
const steps = [go, fill, click, expectText, reload, expectNoText];
const http = { id: "AC2", title: "Ready", type: "http", purpose: "regression", steps: [{ method: "GET", path: "/ready", expect: { status: 200 } }] };

function fail(message) {
    return () => { throw new errors.TimeoutError(message); };
}

test("UI schema accepts all actions and rejects unknown actions, extra keys, and nonlocal paths", () => {
    assert.equal(validateChecks([ui(steps), http]).valid, true);
    assert.equal(validateChecks([ui([{ ...fill, value: "" }])]).valid, true);
    for (const step of [{ action: "hover", text: "Draft report" }, { ...reload, path: "/ui" }, { ...click, role: undefined },
        ...["relative", "https://example.invalid", "//example.invalid", "/\\example.invalid"].map((path) => ({ ...go, path }))]) {
        assert.equal(validateChecks([ui([step])]).valid, false, JSON.stringify(step));
    }
});

test("UI text assertions do not have to appear in the card or earlier steps", () => {
    const checks = [ui([go, { ...expectText, text: "Added successfully" }, expectNoText])];
    assert.deepEqual(validateChecks(checks, { description: "Confirm the change" }), { valid: true, errors: [] });
});

test("advises to add an item that a UI check uses but never enters, and leaves fixed labels alone", () => {
    const button = (name) => ({ ...click, name });
    const shows = (text) => ({ ...expectText, text });
    const enter = (value) => ({ ...fill, value });
    const advice = (...actions) => missingItemAdvice([ui([go, ...actions]), http]);
    assert.deepEqual(advice(button("Edit Squat"), shows("Save changes")), [
        'AC1 step 2 uses "Squat", but no earlier step of this check enters it. The app starts with no data, so if "Squat" is an item, first add it on screen in this check: fill the form and click its button. If it is a fixed label, keep the step.',
    ]);
    assert.match(advice(button("Edit Squat"), enter("Squat"))[0], /^AC1 step 2 uses "Squat"/u);
    assert.match(advice(enter("Dune"), button("Reserve book"), button("Cancel Ravi for Dune"))[0], /^AC1 step 4 uses "Ravi"/u);
    for (const actions of [
        [enter("squat"), button("Add exercise"), shows("Edit Squat")],
        [button("Save changes"), shows("Page 0 of 412"), shows("Week 4 (light)"), button("Import and export")],
        [shows("Note must be 500 characters or fewer"), shows("Only 5 to-dos can be pinned"), shows("Exercises")],
    ]) {
        assert.deepEqual(advice(...actions), []);
    }
});

test("runs a mixed suite with one headless Chromium instance, separate contexts and fresh apps", async () => {
    const appPids = [];
    const { calls, launchBrowser } = fakeBrowser({ hooks: { async goto(url) {
        const response = await fetch(new URL("/pid", url));
        appPids.push((await response.json()).pid);
        return null;
    } } });
    const results = await runChecks([ui(steps), http, ui([go], "AC3")], app, { launchBrowser });
    assert.deepEqual(results.map(({ type, passed }) => [type, passed]), [["ui", true], ["http", true], ["ui", true]]);
    const [first, second] = calls.filter(([name]) => name === "goto");
    assert.deepEqual([first[2], second[2]], [{ timeout: 20_000 }, { timeout: 20_000 }]);
    assert.equal(new URL(first[1]).pathname, "/ui");
    assert.equal(new Set(appPids).size, 2);
    assert.deepEqual(calls, [
        ["launch", { headless: true, timeout: 20_000 }], ["newContext"], ["newPage"], first,
        ["fill", fill.label, fill.value, { timeout: 5_000 }], ["click", click.role, { name: click.name }, { timeout: 5_000 }],
        ["waitFor", expectText.text, { visible: true }, { state: "visible", timeout: 5_000 }], ["reload", { timeout: 20_000 }],
        ["waitFor", expectNoText.text, { visible: true }, { state: "hidden", timeout: 5_000 }], ["contextClose"],
        ["newContext"], ["newPage"], second, ["contextClose"], ["browserClose"],
    ]);
});

test("writes a repeat out in full in every UI step but keeps it short in the report", async () => {
    const { calls, launchBrowser } = fakeBrowser();
    const note = "{{repeat:a:500}}";
    const long = [{ ...go, path: "/ui?q={{repeat:q:4}}" }, { ...fill, value: note }, { ...click, name: "Save {{repeat:b:3}}" }, { ...expectText, text: `Note ${note}` },
        { ...fill, label: "Note for {{repeat:c:2}}", value: "{{repeat:a:501}}" }];
    const [result] = await runChecks([ui(long)], app, { launchBrowser });
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.deepEqual(result.steps.map(({ action }) => action), long);
    assert.equal(new URL(calls.find(([name]) => name === "goto")[1]).search, "?q=qqqq");
    const values = calls.filter(([name]) => ["fill", "click", "waitFor"].includes(name)).map(([, ...args]) => args.slice(0, 2));
    assert.deepEqual([values[0][1], values[1][1], values[2][0]], ["a".repeat(500), { name: "Save bbb" }, `Note ${"a".repeat(500)}`]);
    assert.deepEqual(values[3], ["Note for cc", "a".repeat(501)]);
});

test("when several controls contain the name, the one with exactly that name is used", async () => {
    const several = (exact) => {
        if (!exact) throw new Error("locator: Error: strict mode violation: resolved to 2 elements");
    };
    const { calls, launchBrowser } = fakeBrowser({ hooks: {
        fill: (_label, _value, _options, exact) => several(exact),
        click: (_role, { exact }) => several(exact),
    } });
    const [result] = await runChecks([ui([{ ...fill, label: "Hours" }, { ...click, name: "Edit Dune" }])], app, { launchBrowser });
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.deepEqual(calls.filter(([name]) => name === "fill").map(([, , , , exact]) => exact), [undefined, "exact"]);
    assert.deepEqual(calls.filter(([name]) => name === "click").map(([, , locator]) => locator), [{ name: "Edit Dune" }, { name: "Edit Dune", exact: true }]);
});

test("expectation timeouts reproduce but missing controls and failed navigation do not", async () => {
    for (const { step, hooks, assertion, detail } of [
        { step: expectText, hooks: { waitFor: fail("not visible") }, assertion: true, detail: /expectation timed out/u },
        { step: expectNoText, hooks: { waitFor: fail("still visible") }, assertion: true, detail: /Expect no visible text/u },
        { step: fill, hooks: { fill: fail("missing input") }, detail: /missing input/u },
        { step: click, hooks: { click: fail("missing button") }, detail: /missing button/u },
        { step: go, hooks: { goto: () => ({ ok: () => false, status: () => 404 }) }, detail: /HTTP 404/u },
        { step: expectText, hooks: { waitFor: () => assert.fail("page closed") }, detail: /page closed/u },
    ]) {
        const { calls, launchBrowser } = fakeBrowser({ hooks });
        const check = ui([step, reload]);
        const [result] = await runChecks([check], app, { launchBrowser });
        assert.equal(result.passed, false);
        assert.equal(result.steps.length, 1);
        assert.equal(result.steps[0].assertionFailed, assertion);
        assert.match(result.steps[0].detail, detail);
        assert.equal(matchesBaseline(check, result), assertion === true);
        assert.deepEqual(calls.slice(-2), [["contextClose"], ["browserClose"]]);
    }
});

test("UI self-check explains fresh state for missing elements but not unrelated failures", async () => {
    for (const { step, hooks, purpose = "reproduces", note } of [
        { step: fill, hooks: { fill: fail("missing input") }, note: true },
        { step: click, hooks: { click: fail("locator.click: Timeout 5000ms exceeded.") }, note: true },
        { step: expectText, hooks: { waitFor: fail("not visible") }, purpose: "regression", note: true },
        { step: go, hooks: { goto: () => ({ ok: () => false, status: () => 404 }) }, note: true },
        { step: expectNoText, hooks: { waitFor: fail("still visible") }, purpose: "regression", note: false },
        { step: click, hooks: { click: fail("Timeout 5000ms exceeded. locator resolved to a disabled button") }, note: false },
    ]) {
        const { launchBrowser } = fakeBrowser({ hooks });
        const checks = [{ ...ui([step]), purpose }, { ...http, purpose: "reproduces", steps: [{ method: "GET", path: "/ready", expect: { status: 404 } }] }];
        const { report, errors: mismatches } = await runSelfCheck(checks, { appConfig: app, launchBrowser }, 1, () => {});
        const [result] = report.results;
        assert.deepEqual(mismatches, [result.mismatch]);
        assert.equal(result.mismatch.endsWith("Note: each check starts on a fresh app with no data."), note, result.mismatch);
    }
});

test("closes browser after a context error, and closes the context when a page cannot open", async () => {
    const error = "could not initialize";
    for (const setup of ["newContext", "newPage"]) {
        const { calls, launchBrowser } = fakeBrowser({ hooks: { [setup]: fail(error) } });
        const [result] = await runChecks([ui([go])], app, { launchBrowser });
        assert.deepEqual(result, { id: "AC1", type: "ui", passed: false, steps: [], error });
        assert.deepEqual(calls.slice(-2), [[setup === "newContext" ? setup : "contextClose"], ["browserClose"]]);
    }
});

test("self-check opens a fresh browser and app after a UI runner error", async () => {
    let launches = 0;
    const appPids = [];
    const { calls, launchBrowser } = fakeBrowser({ hooks: {
        launch() { launches++; },
        async goto(url) {
            const response = await fetch(new URL("/pid", url));
            appPids.push((await response.json()).pid);
            return null;
        },
        waitFor() {
            if (launches === 1) {
                throw new Error("page closed");
            }
            throw new errors.TimeoutError("text not visible");
        },
    } });
    const { report, errors: mismatches } = await runSelfCheck([ui([go, expectText])], { appConfig: app, launchBrowser }, 1, () => {});
    assert.equal(report.status, "passed");
    assert.deepEqual(mismatches, []);
    assert.equal(report.results[0].runnerRetries, 1);
    assert.equal(report.results[0].steps.at(-1).assertionFailed, true);
    assert.equal(new Set(appPids).size, 2);
    assert.equal(calls.filter(([action]) => action === "browserClose").length, 2);
});

test("the UI runner refuses an external navigation even when called without the suite validator", async () => {
    const { calls, launchBrowser } = fakeBrowser();
    const browser = await launchBrowser();
    const result = await runUiCheck(ui([{ ...go, path: "//example.invalid" }]), "http://127.0.0.1:8000", browser);
    await browser.close();
    assert.match(result.steps[0].detail, /only navigate to the local app/u);
    assert.equal(calls.some(([action]) => action === "goto"), false);
});

test("missing Chromium is a runner error per UI check, not reproduction or an app error", async () => {
    const { calls, launchBrowser } = fakeBrowser({ hooks: { launch() {
        throw new Error("browserType.launch: Executable doesn't exist at chromium_headless_shell");
    } } });
    const checks = [ui([go]), http, ui([go], "AC3")];
    const { report, errors: mismatches } = await runSelfCheck(checks, { appConfig: app, launchBrowser }, 1, (event) => {
        assert.deepEqual(event.results.map(({ type }) => type), ["ui", "http", "ui"]);
    });
    assert.equal(report.status, "runner_error");
    assert.equal(report.results[1].passed, true);
    for (const result of [report.results[0], report.results[2]]) {
        assert.equal(result.error, "Chromium not installed");
        assert.equal(result.runnerRetries, 1);
        assert.equal(result.passed, false);
        assert.deepEqual(result.steps, []);
    }
    assert.deepEqual(mismatches, []);
    assert.deepEqual(calls, Array.from({ length: 4 }, () => ["launch", { headless: true, timeout: 20_000 }]));
});

test("real Chromium runs UI steps against the fixture app", async (t) => {
    const [result] = await runChecks([ui(steps)], app);
    if (result.error === "Chromium not installed") {
        t.skip("Playwright Chromium is not installed; fake-browser tests cover UI checks in CI.");
        return;
    }
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.equal(result.steps.length, steps.length);
});
