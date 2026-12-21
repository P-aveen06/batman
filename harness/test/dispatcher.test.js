import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createDispatcher, createMirror } from "../dispatcher.js";
import { createBoardClient, LeaseLostError } from "../lib/board-client.js";
import { readHarnessConfig } from "../lib/config.js";
import { withRunContext } from "../lib/run-context.js";
import { createRunLog } from "../lib/run-log.js";
import { createState, stepsFingerprint } from "../lib/state.js";
import { JOBS } from "./fixtures/fake-jobs.js";

const token = "mock-harness-secret";
const task = { id: 42, attempt: 1, title: "Fixture card" };
const allSteps = JOBS.build.STEPS.flatMap((step) => [`start ${step}`, `end ${step}`]);

function reply(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
}

function routeBoard(fake, req, res, body) {
    if (req.method !== "POST" || req.headers.authorization !== `Bearer ${token}`) return reply(res, 401, {});
    if (req.url === "/api/harness/claim") {
        if (!fake.queued) return reply(res, 204);
        fake.queued = false;
        fake.lease = {
            task_id: task.id, job: "build", holder: body.holder, epoch_id: `epoch-${++fake.epochs}`,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
        };
        return reply(res, 200, { task, lease: fake.lease });
    }
    const route = req.url.split("/").at(-1);
    if (!req.url.startsWith(`/api/harness/tasks/${task.id}/`)) return reply(res, 404, {});
    if (route === "result") fake.resultRequests.push(body);
    if (route === "result" && fake.results.has(body.idempotency_key)) {
        return reply(res, 200, fake.results.get(body.idempotency_key));
    }
    const fault = fake.faults.get(route)?.shift();
    if (fault === "drop") return req.socket.destroy();
    if (typeof fault === "number") return reply(res, fault, {});
    if (req.headers["x-lease-epoch"] !== fake.lease?.epoch_id) return reply(res, 409, {});
    switch (route) {
        case "heartbeat":
            return reply(res, 200, { hold_requested: fake.hold });
        case "events":
        case "acceptance-checks":
            fake.events.set(body.idempotency_key, body);
            return reply(res, 200, body);
        case "result":
            fake.results.set(body.idempotency_key, body);
            fake.lease = undefined;
            return reply(res, fault === "commit-503" ? 503 : 200, body);
        default:
            return reply(res, 404, {});
    }
}

async function setup(t, overrides = {}, mirror) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-dispatcher-"));
    const fake = { queued: true, epochs: 0, hold: false, results: new Map(), events: new Map(), resultRequests: [], faults: new Map() };
    const server = createServer(async (req, res) => {
        let text = "";
        for await (const chunk of req) text += chunk;
        if (fake.beforeHeartbeat && req.url.endsWith("/heartbeat")) await fake.beforeHeartbeat();
        routeBoard(fake, req, res, JSON.parse(text || "{}"));
    });
    t.after(() => {
        server.closeAllConnections();
        server.close();
        rmSync(dir, { recursive: true, force: true });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const env = {
        BOARD_URL: `http://127.0.0.1:${server.address().port}`, HARNESS_TOKEN: token, HARNESS_DATA_DIR: dir,
        HOLDER: "test-harness", HARNESS_CLAIM_MS: "5", HARNESS_HEARTBEAT_MS: "10", HARNESS_LEASE_GRACE_MS: "1000",
        HARNESS_IDLE_LOG_MS: "25", HARNESS_RETRY_DELAYS_MS: "1,2", ...overrides,
    };
    const config = readHarnessConfig(env);
    const state = createState(dir);
    const workspace = state.workspaceFor(task.id);
    const logFile = join(dir, "state", "run-log.jsonl");
    const log = createRunLog({ file: logFile, sha: "test-sha", secrets: [token], mirror });
    const board = createBoardClient({ ...config, retryDelaysMs: config.intervals.retryDelaysMs });
    const lines = (file) => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    return {
        fake, state, workspace, dir, env, config, log, board,
        logs: () => lines(logFile).map((line) => JSON.parse(line)),
        trace: () => lines(join(workspace, "trace")),
        dispatcher: createDispatcher({ config, board, jobs: JOBS, state, log }),
    };
}

async function setupWithMirror(t) {
    const send = createMirror();
    const mirrored = [];
    const pending = [];
    const h = await setup(t, {}, (entry) => {
        mirrored.push(entry.event);
        const request = send(entry);
        pending.push(request);
        return request;
    });
    h.assertLocalTransitions = async (outcomes) => {
        await Promise.allSettled(pending);
        assert.ok(mirrored.includes("claim"));
        assert.ok(!mirrored.some((event) => ["paused", "card_moved"].includes(event)));
        const entries = h.logs();
        assert.deepEqual(entries.filter(({ event }) => event === "card_moved").map(({ details }) => details.outcome), outcomes);
        assert.ok(!entries.some(({ level, details }) => level === "warn" && details?.reason === "mirror_failed"));
    };
    return h;
}

async function until(predicate, timeout = 6_000) {
    const end = Date.now() + timeout;
    while (!predicate()) {
        if (Date.now() > end) assert.fail("Timed out waiting for dispatcher state");
        await delay(5);
    }
}

function gateStep(h, step = "02-two") {
    const file = join(h.workspace, `hold-${step}`);
    writeFileSync(file, "");
    return () => rmSync(file, { force: true });
}

function results(h) {
    return [...h.fake.results.values()].map(({ outcome, idempotency_key }) => [outcome, idempotency_key]);
}

function startChild(t, h) {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../dispatcher.js", import.meta.url))], {
        env: { ...process.env, ...h.env, NIGHTSHIFT_JOBS_MODULE: new URL("./fixtures/fake-jobs.js", import.meta.url).href },
        stdio: "ignore",
    });
    const exited = once(child, "exit");
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await exited;
    });
    return { child, exited };
}

test("mirror skips writes without a run and reuses event keys in a fresh run of the same thread", async () => {
    const mirror = createMirror();
    const entries = [
        { event: "claim" },
        { event: "step_failed", step: "01-one" },
        { event: "step_failed", step: "02-two" },
        { event: "step_failed", step: "01-one" },
        { event: "limit_hit", step: "01-one" },
    ];
    assert.equal(await mirror(entries[0]), undefined);

    async function replay(leaseEpoch) {
        const keys = [];
        const board = { event: (_card, _epoch, body) => keys.push(body.idempotency_key) };
        await withRunContext({ card: task.id, threadId: "build-1", leaseEpoch, board }, async () => {
            for (const entry of entries) await mirror(entry);
        });
        return keys;
    }

    const first = await replay("epoch-1");
    assert.deepEqual(first, [
        "card-42:build-1:-:claim:1",
        "card-42:build-1:01-one:step_failed:1",
        "card-42:build-1:02-two:step_failed:1",
        "card-42:build-1:01-one:step_failed:2",
        "card-42:build-1:01-one:limit_hit:1",
    ]);
    assert.deepEqual(await replay("epoch-2"), first);
});

test("claims and completes three steps, retrying a lost result acknowledgment with the same key", async (t) => {
    const h = await setupWithMirror(t);
    h.fake.faults.set("result", ["commit-503"]);
    const { promise: heartbeatGate, resolve: answerHeartbeat } = Promise.withResolvers();
    let heartbeatArrived = false;
    h.fake.beforeHeartbeat = () => {
        heartbeatArrived = true;
        return heartbeatGate;
    };
    let heartbeat;
    const client = createBoardClient({
        ...h.config, retryDelaysMs: h.config.intervals.retryDelaysMs,
        async sleep() {
            // Deliver the 409 after the board releases the lease but before retrying the result.
            answerHeartbeat();
            await assert.rejects(heartbeat, LeaseLostError);
        },
    });
    const board = {
        ...client,
        heartbeat: (...args) => { heartbeat = client.heartbeat(...args); return heartbeat; },
    };
    const dispatcher = createDispatcher({ ...h, board, jobs: JOBS });
    const release = gateStep(h);
    t.after(release);
    t.after(answerHeartbeat);
    const running = dispatcher.runOnce();
    await until(() => heartbeatArrived && h.fake.events.size === 1);
    release();
    await running;
    assert.deepEqual(h.trace(), allSteps);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.equal(h.fake.resultRequests.length, 2);
    assert.deepEqual(h.fake.resultRequests[0], h.fake.resultRequests[1]);
    assert.equal(h.fake.resultRequests[0].branch, "test-branch");
    assert.equal(h.state.readCurrent(), null);
    assert.equal(h.logs().filter(({ event }) => event === "step_succeeded").length, 3);
    assert.ok(!h.logs().some(({ event }) => event === "lease_lost"));
    await h.assertLocalTransitions(["done"]);
});

test("recovers a pending result after the first set of retries is exhausted", async (t) => {
    const h = await setup(t);
    h.fake.faults.set("result", [503, 503, 503]);
    await assert.rejects(h.dispatcher.runOnce(), /Board HTTP 503/u);
    const pending = h.state.readCurrent().pendingResult;
    assert.equal(h.fake.results.size, 0);
    assert.equal(pending.idempotency_key, "card-42:build-1:result-1:done");
    await h.dispatcher.runOnce();
    assert.deepEqual(h.trace(), allSteps);
    assert.ok(h.fake.resultRequests.every((body) => body.idempotency_key === pending.idempotency_key));
    assert.deepEqual(results(h), [["done", pending.idempotency_key]]);
    assert.equal(h.state.readCurrent(), null);
});

test("hold waits for the running step, and a resumed claim replays finished steps", async (t) => {
    const h = await setupWithMirror(t);
    const release = gateStep(h);
    t.after(release);
    const paused = h.dispatcher.runOnce();
    await until(() => h.trace().includes("start 02-two"));
    h.fake.hold = true;
    await until(() => h.logs().some(({ event }) => event === "hold_requested"));
    release();
    await paused;
    assert.deepEqual(h.trace(), allSteps.slice(0, 4));
    assert.deepEqual(results(h), [["paused", "card-42:build-1:result-1:paused"]]);
    assert.equal(h.logs().filter(({ event }) => event === "paused").length, 1);
    assert.equal(h.logs().filter(({ event }) => event === "hold_requested").length, 1);
    assert.equal(h.state.readCurrent(), null);

    h.fake.hold = false;
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    assert.deepEqual(h.trace(), allSteps);
    assert.deepEqual(h.logs().filter(({ event }) => event === "step_replayed").map(({ step }) => step), JOBS.build.STEPS.slice(0, 2));
    assert.deepEqual(results(h), [["paused", "card-42:build-1:result-1:paused"], ["done", "card-42:build-1:result-2:done"]]);
    assert.equal(h.state.readManifest(task.id, "build-1").invocations, 2);
    assert.equal(h.logs().filter(({ event }) => event === "resumed").length, 1);
    await h.assertLocalTransitions(["paused", "done"]);
});

test("hold during the last step keeps the completed outcome without logging paused", async (t) => {
    const h = await setup(t);
    const release = gateStep(h, "03-three");
    t.after(release);
    const running = h.dispatcher.runOnce();
    await until(() => h.trace().includes("start 03-three"));
    h.fake.hold = true;
    await until(() => h.logs().some(({ event }) => event === "hold_requested"));
    release();
    await running;
    assert.deepEqual(h.trace(), allSteps);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.ok(!h.logs().some(({ event }) => event === "paused"));
});

test("heartbeat 409 discards the lease without reporting a result", async (t) => {
    const h = await setup(t);
    const release = gateStep(h);
    t.after(release);
    const running = h.dispatcher.runOnce();
    await until(() => h.trace().includes("start 02-two"));
    h.fake.faults.set("heartbeat", [409]);
    await until(() => h.logs().some(({ event }) => event === "lease_lost"));
    release();
    await running;
    assert.deepEqual(h.trace(), allSteps.slice(0, 4));
    assert.equal(h.fake.resultRequests.length, 0);
    assert.equal(h.state.readCurrent(), null);
});

test("result 409 still records lease loss and clears the run", async (t) => {
    const h = await setup(t);
    h.fake.faults.set("result", [409]);
    await h.dispatcher.runOnce();
    assert.deepEqual(h.trace(), allSteps);
    assert.equal(h.fake.resultRequests.length, 1);
    assert.equal(h.fake.results.size, 0);
    assert.equal(h.state.readCurrent(), null);
    assert.ok(h.logs().some(({ event, level }) => event === "lease_lost" && level === "warn"));
    assert.deepEqual(h.logs().find(({ event }) => event === "card_moved").details, { outcome: "lease_lost" });
});

test("lease grace expires even if a heartbeat request never settles", async (t) => {
    const h = await setup(t, { HARNESS_HEARTBEAT_MS: "5", HARNESS_LEASE_GRACE_MS: "35" });
    let beats = 0;
    const board = { ...h.board, heartbeat: () => { beats++; return new Promise(() => {}); } };
    const dispatcher = createDispatcher({ ...h, board, jobs: JOBS });
    const release = gateStep(h);
    t.after(release);
    const running = dispatcher.runOnce();
    await until(() => h.logs().some(({ event }) => event === "lease_lost"));
    release();
    await running;
    assert.equal(beats, 1);
    assert.equal(h.fake.resultRequests.length, 0);
    assert.equal(h.state.readCurrent(), null);
});

test("SIGKILL restart adopts the same lease, replays the first step, and completes", { timeout: 15_000 }, async (t) => {
    const h = await setup(t);
    const release = gateStep(h);
    const first = startChild(t, h);
    await until(() => h.trace().includes("start 02-two"));
    assert.equal(h.state.readCurrent().task.title, task.title);
    first.child.kill("SIGKILL");
    assert.deepEqual(await first.exited, [null, "SIGKILL"]);
    release();

    const second = startChild(t, h);
    await until(() => h.fake.results.size === 1 && !h.state.readCurrent());
    second.child.kill("SIGTERM");
    assert.deepEqual(await second.exited, [0, null]);
    assert.equal(h.fake.epochs, 1);
    assert.deepEqual(h.trace(), [...allSteps.slice(0, 3), ...allSteps.slice(2)]);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.equal(h.state.readManifest(task.id, "build-1").invocations, 1);
    assert.deepEqual(h.logs().filter(({ event }) => event === "step_replayed").map(({ step }) => step), ["01-one"]);
    assert.ok(h.logs().some(({ event }) => event === "recovery"));
    assert.ok(h.logs().some(({ event }) => event === "shutdown"));
    assert.ok([...h.fake.events.values()].some(({ kind, actor }) => kind === "claim" && actor === "harness"));
    assert.equal(existsSync(join(h.dir, "state", "harness.pid")), false);
});

test("version mismatch uses a new thread, calls onRestart, and never reports the old thread", async (t) => {
    const h = await setup(t);
    const old = { jobVersion: "old", stepsFingerprint: stepsFingerprint(JOBS.build.STEPS), startCommit: "start", gitSha: "old-sha", invocations: 4 };
    h.state.writeManifest(task.id, "build-1", old);
    await h.dispatcher.runOnce();
    assert.equal(readFileSync(join(h.workspace, "restarted"), "utf8"), "old");
    assert.deepEqual(h.trace(), allSteps);
    assert.deepEqual(results(h), [["done", "card-42:build-1.r1:result-1:done"]]);
    assert.deepEqual(h.state.readManifest(task.id, "build-1"), old);
    assert.equal(h.state.readManifest(task.id, "build-1.r1").startCommit, "start");
    assert.ok(h.logs().some(({ event, details }) => event === "recovery" && details?.reason === "version_mismatch"));
});

test("stop keeps current state and a recovery transport error neither clears it nor claims", async (t) => {
    const h = await setup(t);
    const release = gateStep(h);
    t.after(release);
    const started = h.dispatcher.start();
    await until(() => h.trace().includes("start 02-two"));
    const stopped = h.dispatcher.stop();
    release();
    await stopped;
    await started;
    assert.deepEqual(h.trace(), allSteps.slice(0, 4));
    assert.equal(h.fake.resultRequests.length, 0);
    const saved = h.state.readCurrent();
    assert.equal(saved.threadId, "build-1");
    h.fake.faults.set("heartbeat", ["drop", "drop", "drop"]);
    const replacement = createDispatcher({ ...h, jobs: JOBS });
    await assert.rejects(replacement.runOnce(), /Board request failed/u);
    assert.deepEqual(h.state.readCurrent(), saved);
    assert.equal(h.fake.epochs, 1);
    await replacement.runOnce();
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.deepEqual(h.trace(), allSteps);
});

test("reports step errors in one line with secrets redacted", async (t) => {
    const h = await setup(t);
    writeFileSync(join(h.workspace, "fail-02-two"), `broken\ncredential ${token}`);
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["failed", "card-42:build-1:result-1:failed"]]);
    assert.equal(h.fake.resultRequests[0].remarks, "broken credential [redacted]");
    assert.equal(h.logs().find(({ event }) => event === "step_failed").details.error, "broken credential [redacted]");
    const records = await h.state.journalFor(task.id).list({ taskId: "build", epochId: "build-1" });
    assert.ok(!JSON.stringify(records).includes(token));
    assert.equal(h.state.readCurrent(), null);
});

test("logs idle on the configured cadence and clears a lost recovery lease", async (t) => {
    const h = await setup(t);
    h.fake.queued = false;
    h.state.writeCurrent({ card: task.id, job: "build", attempt: 1, leaseEpoch: "expired", threadId: "build-1" });
    let now = 0;
    const dispatcher = createDispatcher({ ...h, jobs: JOBS, clock: { now: () => now } });
    await dispatcher.runOnce();
    assert.equal(h.state.readCurrent(), null);
    now += 24;
    await dispatcher.runOnce();
    now += 1;
    await dispatcher.runOnce();
    await dispatcher.runOnce();
    assert.deepEqual(h.logs().map(({ event }) => event), ["lease_lost", "card_moved", "idle"]);
});
