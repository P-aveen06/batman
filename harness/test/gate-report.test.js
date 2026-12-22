import assert from "node:assert/strict";
import test from "node:test";
import { createGateReporter } from "../lib/gate-report.js";
import { AnalysisTimeoutError } from "../lib/sonar-wait.js";

const head = "b".repeat(40);
const checkedAt = "2026-01-02T03:04:05.000Z";
const config = {
    project: "alpha", repo: "owner/alpha", githubToken: "fake-gate-github-42", baseBranch: "main", integrationBranch: "agent/integration",
    sonar: { token: "fake-gate-sonar-42", projectKey: "alpha-key", baseUrl: "https://sonar.example", organization: "org" },
    sonarPoll: { intervalMs: 5, timeoutMs: 60_000 },
};
const okGate = { status: "OK", conditions: [{ metricKey: "new_coverage", actualValue: "91.2", errorThreshold: "80", status: "OK" }] };
const errorGate = { status: "ERROR", conditions: [{ metricKey: "new_duplicated_lines_density", actualValue: "7.5", errorThreshold: "3", status: "ERROR" }] };
const never = (options) => new Promise((_, reject) => {
    options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
});

// Waits for a condition by yielding to the event loop, so no test sleeps for real.
async function until(predicate) {
    let turns = 0;
    while (!predicate()) {
        turns += 1;
        assert.ok(turns < 1_000, "The condition never held");
        await new Promise((resolve) => setImmediate(resolve));
    }
}

function fakes({ board = {}, github = {}, sonar = {}, waitFor, shutdown = new AbortController().signal } = {}) {
    const calls = { gates: [], waits: [], warnings: [] };
    const reporter = createGateReporter({
        board: { async gate(projectId, body) { calls.gates.push({ projectId, body }); }, ...board },
        log: { warn: (event, entry) => calls.warnings.push({ event, entry }) },
        shutdown,
        now: () => checkedAt,
        makeGitHub: () => ({ async findPull() { return { number: 8, head: { sha: head } }; }, ...github }),
        makeSonar: () => ({ async projectGate() { return okGate; }, async gate() { return errorGate; }, ...sonar }),
        waitFor: waitFor ?? (async (options) => { calls.waits.push(options); }),
    });
    return { reporter, calls };
}

test("sends the main gate, then the gate of the open integration pull request at the commit that was analysed", async () => {
    const { reporter, calls } = fakes();
    await reporter.report(config);
    assert.deepEqual(calls.gates.map(({ projectId, body }) => [projectId, body.target]), [["alpha", "main"], ["alpha", "integration"]]);
    assert.deepEqual(calls.gates[0].body, {
        target: "main", status: "passed", checked_at: checkedAt,
        conditions: [{ metric: "new_coverage", actual: "91.2", threshold: "80", ok: true }],
    });
    assert.deepEqual(calls.gates[1].body, {
        target: "integration", commit: head, status: "failed", checked_at: checkedAt,
        conditions: [{ metric: "new_duplicated_lines_density", actual: "7.5", threshold: "3", ok: false }],
    });
    const { signal, log, ...waited } = calls.waits[0];
    assert.deepEqual(waited, { token: "fake-gate-sonar-42", projectKey: "alpha-key", baseUrl: "https://sonar.example", pr: 8, sha: head, intervalMs: 5, timeoutMs: 60_000 });
    assert.deepEqual(calls.warnings, []);
});

test("a Sonar status that is neither OK nor ERROR is sent as none, and a condition without a value is sent as null", async () => {
    const { reporter, calls } = fakes({
        sonar: {
            async projectGate() { return { status: "NONE", conditions: [{ metricKey: "new_bugs", status: "NO_VALUE" }] }; },
            async gate() { return { status: "IN_PROGRESS", conditions: [] }; },
        },
    });
    await reporter.report(config);
    assert.deepEqual(calls.gates.map(({ body }) => [body.target, body.status]), [["main", "none"], ["integration", "none"]]);
    assert.deepEqual(calls.gates[0].body.conditions, [{ metric: "new_bugs", actual: null, threshold: null, ok: false }]);
});

test("without an open integration pull request only the main gate is sent, and nothing waits for an analysis", async () => {
    const { reporter, calls } = fakes({ github: { async findPull() { return null; } } });
    await reporter.report(config);
    assert.deepEqual(calls.gates.map(({ body }) => body.target), ["main"]);
    assert.deepEqual(calls.waits, []);
});

test("an analysis that never comes sends only the main gate, and one warning names the integration target", async () => {
    const { reporter, calls } = fakes({ waitFor: async () => { throw new AnalysisTimeoutError(60_000); } });
    await reporter.report(config);
    assert.deepEqual(calls.gates.map(({ body }) => body.target), ["main"]);
    assert.deepEqual(calls.warnings.map(({ event, entry }) => [event, entry.project, entry.details.reason, entry.details.target]), [
        ["recovery", "alpha", "gate_report_failed", "integration"],
    ]);
});

test("a failed Sonar read is one warning with the token redacted, and the integration gate is still sent", async () => {
    const { reporter, calls } = fakes({
        sonar: {
            async projectGate() { throw new Error("Sonar rejected fake-gate-sonar-42"); },
            async gate() { return okGate; },
        },
    });
    await reporter.report(config);
    assert.deepEqual(calls.gates.map(({ body }) => [body.target, body.status]), [["integration", "passed"]]);
    assert.deepEqual(calls.warnings.map(({ entry }) => [entry.details.target, entry.details.error]), [["main", "Sonar rejected [redacted]"]]);
});

test("a rejected gate post is one warning, and the other gate is still sent", async () => {
    const { reporter, calls } = fakes({
        board: {
            async gate(projectId, body) {
                if (body.target === "main") throw new Error("Board HTTP 503");
                calls.gates.push({ projectId, body });
            },
        },
    });
    await reporter.report(config);
    assert.deepEqual(calls.gates.map(({ body }) => body.target), ["integration"]);
    assert.deepEqual(calls.warnings.map(({ entry }) => [entry.details.target, entry.details.error]), [["main", "Board HTTP 503"]]);
});

test("a newer report for the same project aborts the older one, which sends nothing more and logs nothing", async () => {
    let waits = 0;
    const { reporter, calls } = fakes({
        waitFor(options) {
            waits += 1;
            return waits === 1 ? never(options) : Promise.resolve();
        },
    });
    const first = reporter.report(config);
    await until(() => waits === 1);
    const second = reporter.report(config);
    await Promise.all([first, second]);
    assert.deepEqual(calls.gates.map(({ body }) => body.target), ["main", "main", "integration"]);
    assert.deepEqual(calls.warnings, []);
    await reporter.settled();
});

test("shutdown aborts every report without a warning, and settled waits until they have stopped", async () => {
    const shutdown = new AbortController();
    const { reporter, calls } = fakes({ waitFor: never, shutdown: shutdown.signal });
    const done = reporter.report(config);
    await until(() => calls.gates.length === 1);
    shutdown.abort("shutdown");
    await reporter.settled();
    await done;
    assert.deepEqual(calls.gates.map(({ body }) => body.target), ["main"]);
    assert.deepEqual(calls.warnings, []);
});

test("a report that starts after shutdown sends nothing", async () => {
    const shutdown = new AbortController();
    shutdown.abort("shutdown");
    const { reporter, calls } = fakes({ shutdown: shutdown.signal });
    await reporter.report(config);
    assert.deepEqual(calls.gates, []);
    assert.deepEqual(calls.warnings, []);
});

test("a report without a project id or a Sonar project key sends nothing and starts nothing", async () => {
    const { reporter, calls } = fakes();
    await reporter.report({ ...config, project: undefined });
    await reporter.report({ ...config, sonar: { ...config.sonar, projectKey: undefined } });
    assert.deepEqual(calls.gates, []);
    assert.deepEqual(calls.waits, []);
    assert.deepEqual(calls.warnings, []);
});
