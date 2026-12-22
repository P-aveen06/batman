import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentTrace } from "../lib/agent-run.js";
import { withRunContext } from "../lib/run-context.js";

const at = "2026-01-01T00:00:00.000Z";
const event = (id, kind = "model.requested") => ({ id, traceId: "trace-1", runId: "run-1", kind, timestamp: at, data: { turn: 1 } });
const ids = (events) => events.map(({ id }) => id);

function tempDir(t) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-card-trace-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function traceEnv(t, { dir, file }) {
    const names = ["OMEGA_TRACE_DIR", "OMEGA_TRACE_FILE"];
    const previous = names.map((name) => process.env[name]);
    t.after(() => {
        names.forEach((name, index) => {
            if (previous[index] === undefined) delete process.env[name];
            else process.env[name] = previous[index];
        });
    });
    for (const name of names) delete process.env[name];
    if (dir) process.env.OMEGA_TRACE_DIR = dir;
    if (file) process.env.OMEGA_TRACE_FILE = file;
}

const readTrace = (dir, name) => JSON.parse(readFileSync(join(dir, name), "utf8"));

test("each card thread gets one trace file its agents share, and a resumed thread appends to it", async (t) => {
    const dir = tempDir(t);
    traceEnv(t, { dir });
    const seen = [];
    const hook = { record: (value) => { seen.push(value); } };
    const run = (threadId) => ({ card: 42, threadId });

    await withRunContext(run("build-1"), async () => {
        await agentTrace(hook).record(event("evt-planner"));
        await agentTrace(hook).record(event("evt-builder", "tool.finished"));
    });
    assert.deepEqual(readTrace(dir, "card-42-build-1.json"), [event("evt-planner"), event("evt-builder", "tool.finished")]);

    // A restart resumes the same thread in a new run context: the file keeps what it had and grows.
    await withRunContext(run("build-1"), async () => { await agentTrace(hook).record(event("evt-resumed")); });
    assert.deepEqual(ids(readTrace(dir, "card-42-build-1.json")), ["evt-planner", "evt-builder", "evt-resumed"]);

    // A restarted thread has its own file, so the first one is left as it was.
    await withRunContext(run("build-1.r1"), async () => { await agentTrace(hook).record(event("evt-restart")); });
    assert.deepEqual(ids(readTrace(dir, "card-42-build-1.r1.json")), ["evt-restart"]);
    assert.deepEqual(ids(readTrace(dir, "card-42-build-1.json")), ["evt-planner", "evt-builder", "evt-resumed"]);
    assert.equal(seen.length, 4);
});

test("outside a card's run, OMEGA_TRACE_DIR alone adds no sink and the observer is used as it is", (t) => {
    traceEnv(t, { dir: tempDir(t) });
    const hook = { record() {} };
    assert.equal(agentTrace(hook), hook);
});

test("a trace file that cannot be written does not fail the agent, and the observer still gets the event", async (t) => {
    const dir = tempDir(t);
    traceEnv(t, { dir });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "card-42-build-1.json"), "not json");
    const seen = [];
    await withRunContext({ card: 42, threadId: "build-1" }, async () => {
        await agentTrace({ record: (value) => { seen.push(value); } }).record(event("evt-1"));
    });
    assert.deepEqual(ids(seen), ["evt-1"]);
    assert.equal(readFileSync(join(dir, "card-42-build-1.json"), "utf8"), "not json");
});

test("with OMEGA_TRACE_FILE set, a card run writes to the shared file and to its card file", async (t) => {
    const dir = tempDir(t);
    traceEnv(t, { dir, file: join(dir, "logs", "omega-trace.json") });
    await withRunContext({ card: 7, threadId: "build-1" }, async () => {
        await agentTrace({ record() {} }).record(event("evt-1"));
    });
    assert.deepEqual(ids(readTrace(dir, join("logs", "omega-trace.json"))), ["evt-1"]);
    assert.deepEqual(ids(readTrace(dir, "card-7-build-1.json")), ["evt-1"]);
});
