import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { entrypoint, ModelProviderHttpError, task as omegaTask } from "@future-agi/omega-core";
import { createDispatcher, createMirror } from "../dispatcher.js";
import { STEPS as shipSteps } from "../jobs/ship.js";
import { STEPS as validationSteps } from "../jobs/validation.js";
import { createBoardClient, LeaseLostError } from "../lib/board-client.js";
import { readHarnessConfig } from "../lib/config.js";
import { createHealthCheck } from "../lib/health.js";
import { readProjects } from "../lib/projects.js";
import { loggedStep, withRunContext } from "../lib/run-context.js";
import { createRunLog } from "../lib/run-log.js";
import { CommandTimeoutError } from "../lib/run-shell.js";
import { createState, stepsFingerprint } from "../lib/state.js";
import { UnstoppableProcessError } from "../lib/tirion.js";
import { JOBS } from "./fixtures/fake-jobs.js";
import { routeHealthFetch, setupHealthApis } from "./fixtures/health-support.js";

const token = "mock-harness-secret";
const task = { id: 42, attempt: 1, title: "Fixture card" };
const allSteps = JOBS.build.STEPS.flatMap((step) => [`start ${step}`, `end ${step}`]);

function reply(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
}

function healthReply(fake, req, res, body) {
    if (req.headers["x-lease-epoch"]) return reply(res, 400, {});
    fake.healthReports.push(body);
    return reply(res, 200, body);
}

function saveResult(fake, res, body, fault) {
    const saved = fake.resultTo ? { ...body, details: { to: fake.resultTo } } : body;
    fake.results.set(body.idempotency_key, saved);
    fake.lease = undefined;
    return reply(res, fault === "commit-503" ? 503 : 200, saved);
}

function routeFake(fake, req, res, body) {
    if (req.method === "GET" && req.url === "/api/tasks") {
        return fake.tasksFault ? reply(res, fake.tasksFault, {}) : reply(res, 200, fake.tasks);
    }
    return routeBoard(fake, req, res, body);
}

function routeBoard(fake, req, res, body) {
    if (req.method !== "POST" || req.headers.authorization !== `Bearer ${token}`) return reply(res, 401, {});
    if (req.url === "/api/harness/health") return healthReply(fake, req, res, body);
    if (req.url === "/api/harness/status") {
        fake.statuses.push(body);
        return reply(res, 200, {});
    }
    if (req.url === "/api/harness/claim") {
        fake.claims++;
        fake.claimBodies.push(body);
        if (!fake.queued) return reply(res, 204);
        fake.queued = false;
        fake.lease = {
            task_id: task.id, job: fake.job, holder: body.holder, epoch_id: `epoch-${++fake.epochs}`,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
        };
        return reply(res, 200, { task, lease: fake.lease, project: fake.project, module: fake.module });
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
            return saveResult(fake, res, body, fault);
        default:
            return reply(res, 404, {});
    }
}

async function setup(t, overrides = {}, mirror) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-dispatcher-"));
    const fake = { job: "build", queued: true, epochs: 0, hold: false, results: new Map(), events: new Map(), resultRequests: [],
        faults: new Map(), claims: 0, claimBodies: [], healthReports: [], calls: [], tasks: {}, statuses: [] };
    const server = createServer(async (req, res) => {
        let text = "";
        for await (const chunk of req) text += chunk;
        fake.calls.push(`${req.method} ${req.url}`);
        if (fake.beforeHeartbeat && req.url.endsWith("/heartbeat")) await fake.beforeHeartbeat();
        routeFake(fake, req, res, JSON.parse(text || "{}"));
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
        dispatcher: createDispatcher({ config, board, jobs: JOBS, state, log, checkHealth: async () => [] }),
    };
}

async function setupJob(t, name, steps, options = {}) {
    const h = await setup(t);
    h.fake.job = name;
    const activities = steps.slice(0, -1).map((step) => loggedStep(step, async () => {
        await h.fake.beforeStep?.(step);
        return step;
    }));
    const decide = loggedStep(steps.at(-1), async () => {
        await h.fake.beforeDecide?.();
        return { outcome: h.fake.outcome ?? "done" };
    });
    const job = {
        VERSION: "fake-v1", STEPS: steps,
        create({ journal }) {
            return entrypoint({ name, journal }, async () => {
                for (const step of activities) await step();
                return decide();
            });
        },
    };
    h.jobs = { [name]: job };
    h.dispatcher = createDispatcher({ ...h, checkHealth: async () => [], ...options });
    return h;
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

function installModules(workspace) {
    for (const path of modulePaths(workspace)) {
        mkdirSync(join(path, "pkg"), { recursive: true });
        writeFileSync(join(path, "pkg", "index.js"), "");
    }
}

const modulePaths = (workspace) => [join(workspace, "node_modules"), join(workspace, "web", "node_modules")];

function startChild(t, h, api, jobsModule = "./fixtures/fake-jobs.js") {
    const preload = `globalThis.fetch = (${routeHealthFetch.toString()})(${JSON.stringify(api.url)});`;
    const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`,
        fileURLToPath(new URL("../dispatcher.js", import.meta.url))], {
        env: { ...process.env, ...h.env, NIGHTSHIFT_JOBS_MODULE: new URL(jobsModule, import.meta.url).href },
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

for (const outcome of ["done", "failed"]) {
    test(`re-claiming the same build attempt after ${outcome} runs every step in a new thread`, async (t) => {
        const h = await setup(t);
        const failure = join(h.workspace, "fail-03-three");
        if (outcome === "failed") writeFileSync(failure, "Last step failed");
        await h.dispatcher.runOnce();
        assert.deepEqual(results(h), [[outcome, `card-42:build-1:result-1:${outcome}`]]);
        assert.equal(h.state.readManifest(task.id, "build-1").resultPosted, true);

        rmSync(failure, { force: true });
        h.fake.queued = true;
        await h.dispatcher.runOnce();
        const firstTrace = outcome === "done" ? allSteps : allSteps.slice(0, -1);
        assert.deepEqual(h.trace(), [...firstTrace, ...allSteps]);
        assert.deepEqual(results(h).at(-1), ["done", "card-42:build-1.r1:result-1:done"]);
        assert.ok(!h.logs().some(({ event }) => ["resumed", "step_replayed"].includes(event)));
    });
}

for (const legacy of [false, true]) {
    test(`re-claiming failed validation runs all steps fresh (${legacy ? "legacy journal" : "posted result"})`, async (t) => {
        const h = await setupJob(t, "validation", validationSteps);
        h.fake.outcome = "failed";
        await h.dispatcher.runOnce();
        assert.deepEqual(results(h), [["failed", "card-42:validation-1:result-1:failed"]]);
        const manifest = h.state.readManifest(task.id, "validation-1");
        assert.equal(manifest.resultPosted, true);
        if (legacy) {
            delete manifest.resultPosted;
            h.state.writeManifest(task.id, "validation-1", manifest);
        }

        // The board makes no claim available while held, then queues the same attempt on resume.
        await h.dispatcher.runOnce();
        assert.equal(h.fake.epochs, 1);
        h.fake.outcome = "done";
        h.fake.queued = true;
        await h.dispatcher.runOnce();
        const entries = h.logs();
        assert.deepEqual(results(h).at(-1), ["done", "card-42:validation-1.r1:result-1:done"]);
        assert.deepEqual(entries.filter(({ event }) => event === "step_started").map(({ step }) => step),
            [...validationSteps, ...validationSteps]);
        assert.ok(!entries.some(({ event }) => ["resumed", "step_replayed"].includes(event)));
    });
}

test("a hold mid-validation replays finished steps in the same thread", async (t) => {
    const h = await setupJob(t, "validation", validationSteps);
    const { promise: gate, resolve: release } = Promise.withResolvers();
    t.after(release);
    const heldStep = validationSteps[1];
    h.fake.beforeStep = (step) => step === heldStep ? gate : undefined;
    const running = h.dispatcher.runOnce();
    await until(() => h.logs().some(({ event, step }) => event === "step_started" && step === heldStep));
    h.fake.hold = true;
    await until(() => h.logs().some(({ event }) => event === "hold_requested"));
    release();
    await running;
    assert.deepEqual(results(h), [["paused", "card-42:validation-1:result-1:paused"]]);
    assert.equal(h.state.readManifest(task.id, "validation-1").resultPosted, undefined);

    h.fake.hold = false;
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    const entries = h.logs();
    assert.deepEqual(results(h).at(-1), ["done", "card-42:validation-1:result-2:done"]);
    assert.equal(h.state.readManifest(task.id, "validation-1.r1"), null);
    assert.deepEqual(entries.filter(({ event }) => event === "step_replayed").map(({ step }) => step), validationSteps.slice(0, 2));
    assert.deepEqual(entries.filter(({ event }) => event === "step_started").map(({ step }) => step), validationSteps);
    assert.equal(entries.filter(({ event }) => event === "resumed").length, 1);
});

for (const [job, steps, outcome] of [["ship", shipSteps, "done"], ["validation", validationSteps, "red"]]) {
    test(`${job} ${outcome} acknowledgment marks the thread finished`, async (t) => {
        const h = await setupJob(t, job, steps);
        h.fake.outcome = outcome;
        await h.dispatcher.runOnce();
        assert.deepEqual(results(h), [[outcome, `card-42:${job}-1:result-1:${outcome}`]]);
        assert.equal(h.state.readManifest(task.id, `${job}-1`).resultPosted, true);
    });
}

test("recovers a committed build result even if its lease was released before acknowledgment", async (t) => {
    const h = await setup(t);
    h.fake.faults.set("result", ["commit-503"]);
    const board = createBoardClient({ ...h.config, retryDelaysMs: [] });
    const dispatcher = createDispatcher({ ...h, board, jobs: JOBS });
    await assert.rejects(dispatcher.runOnce(), /Board HTTP 503/u);
    assert.equal(h.fake.lease, undefined);
    const pending = h.state.readCurrent().pendingResult;
    assert.equal(h.state.readManifest(task.id, "build-1").resultPosted, undefined);

    await h.dispatcher.runOnce();
    assert.deepEqual(h.fake.resultRequests, [pending, pending]);
    assert.equal(h.state.readManifest(task.id, "build-1").resultPosted, true);
    assert.equal(h.state.readCurrent(), null);
    assert.deepEqual(h.trace(), allSteps);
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

test("result 409 leaves no posted marker, but a new claim reruns a completed journal", async (t) => {
    const h = await setup(t);
    h.fake.faults.set("result", [409]);
    await h.dispatcher.runOnce();
    assert.deepEqual(h.trace(), allSteps);
    assert.equal(h.fake.resultRequests.length, 1);
    assert.equal(h.fake.results.size, 0);
    assert.equal(h.state.readCurrent(), null);
    assert.ok(h.logs().some(({ event, level }) => event === "lease_lost" && level === "warn"));
    assert.deepEqual(h.logs().find(({ event }) => event === "card_moved").details, { outcome: "lease_lost" });
    assert.equal(h.state.readManifest(task.id, "build-1").resultPosted, undefined);

    h.fake.queued = true;
    await h.dispatcher.runOnce();
    assert.deepEqual(h.trace(), [...allSteps, ...allSteps]);
    assert.deepEqual(results(h), [["done", "card-42:build-1.r1:result-1:done"]]);
    assert.ok(!h.logs().some(({ event }) => ["resumed", "step_replayed"].includes(event)));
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
    const api = await setupHealthApis(t);
    const h = await setup(t, api.env);
    const release = gateStep(h);
    const first = startChild(t, h, api);
    await until(() => h.trace().includes("start 02-two"));
    assert.equal(h.state.readCurrent().task.title, task.title);
    first.child.kill("SIGKILL");
    assert.deepEqual(await first.exited, [null, "SIGKILL"]);
    release();

    const second = startChild(t, h, api);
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
    // Fault only the replacement's heartbeat; an in-flight heartbeat from the stopped process can still arrive.
    // A heartbeat retries once, so the fault must hit both of its attempts; the retry pause is not waited for.
    let failedHeartbeats = 0;
    const board = createBoardClient({
        ...h.config, retryDelaysMs: [], sleep: async () => {},
        fetch(url, options) {
            if (failedHeartbeats < 2 && url.endsWith("/heartbeat")) {
                failedHeartbeats += 1;
                throw new Error("Connection closed");
            }
            return fetch(url, options);
        },
    });
    const replacement = createDispatcher({ ...h, board, jobs: JOBS });
    await assert.rejects(replacement.runOnce(), /Board request failed/u);
    assert.deepEqual(h.state.readCurrent(), saved);
    assert.equal(h.fake.epochs, 1);
    await replacement.runOnce();
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.deepEqual(h.trace(), allSteps);
});

test("stops claiming on health failure, finishes an active card, and resumes after recovery", async (t) => {
    const api = await setupHealthApis(t);
    const h = await setup(t, { ...api.env, HEALTH_INTERVAL_MS: "80000" });
    const interval = h.config.intervals.healthMs;
    const recoveryInterval = 300_000;
    const scheduled = new Map();
    const timers = {
        setInterval, clearInterval,
        setTimeout(callback, ms) {
            if (![interval, recoveryInterval].includes(ms)) return setTimeout(callback, ms);
            scheduled.set(ms, callback);
            return ms;
        },
        clearTimeout(id) { if (!scheduled.delete(id)) clearTimeout(id); },
    };
    async function runScheduled(ms) {
        await until(() => scheduled.has(ms));
        scheduled.get(ms)();
    }
    const checkHealth = createHealthCheck(h.config, { fetch: api.fetch, model: { provider: "opencode", apiKey: api.env.OPENCODE_API_KEY } });
    const dispatcher = createDispatcher({ ...h, jobs: JOBS, checkHealth, timers });
    const release = gateStep(h);
    api.replies.sonar.push(401, 401, { body: { valid: false } });
    const started = dispatcher.start();
    try {
        await until(() => scheduled.has(recoveryInterval));
        await dispatcher.runOnce();
        assert.equal(h.fake.claims, 0);
        await runScheduled(recoveryInterval);
        await until(() => scheduled.has(recoveryInterval));
        assert.equal(h.fake.claims, 0);
        assert.deepEqual(h.fake.healthReports, [{ healthy: false, failures: [{ service: "sonar", status: 401 }] }]);
        await runScheduled(recoveryInterval);
        await until(() => scheduled.has(recoveryInterval));
        assert.deepEqual(h.fake.healthReports.at(-1), { healthy: false, failures: [{ service: "sonar", status: "invalid_credentials" }] });

        await runScheduled(recoveryInterval);
        await until(() => h.trace().includes("start 02-two"));
        assert.equal(h.fake.claims, 1);
        api.replies.github.push(403);
        await runScheduled(interval);
        await until(() => scheduled.has(recoveryInterval));
        h.fake.queued = true;
        release();
        await until(() => h.fake.results.size === 1);
        await dispatcher.runOnce();
        assert.equal(h.fake.claims, 1);
        assert.equal(h.fake.results.values().next().value.outcome, "done");

        await runScheduled(recoveryInterval);
        await until(() => h.fake.results.size === 2 && h.fake.healthReports.length === 5);
        assert.equal(h.fake.epochs, 2);
        const entries = h.logs();
        assert.deepEqual(entries.filter(({ event, level }) => event === "health_check_failed" && level === "error")
            .map(({ details }) => details), [
            { service: "sonar", status: 401 }, { service: "sonar", status: "invalid_credentials" }, { service: "github", status: 403 },
        ]);
        assert.equal(entries.filter(({ event }) => event === "health_check_recovered").length, 2);
        assert.deepEqual(h.fake.healthReports.map(({ healthy }) => healthy), [false, false, true, false, true]);
        for (const secret of [token, ...api.secrets]) {
            assert.ok(!JSON.stringify(entries).includes(secret), "credential in run log");
            assert.ok(!JSON.stringify(h.fake.healthReports).includes(secret), "credential in health report");
        }
    } finally {
        release();
        await dispatcher.stop();
        await started;
    }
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

test("a failed build removes its workspace dependencies after the result is posted", async (t) => {
    const h = await setup(t);
    installModules(h.workspace);
    writeFileSync(join(h.workspace, "fail-03-three"), "Last step failed");
    h.fake.resultTo = "build";
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["failed", "card-42:build-1:result-1:failed"]]);
    assert.equal(modulePaths(h.workspace).some(existsSync), false);
    const cleanup = h.logs().find(({ event }) => event === "workspace_cleanup");
    assert.equal(cleanup.level, "info");
    assert.equal(cleanup.card, task.id);
    assert.deepEqual(cleanup.details, { removed: 2, reason: "card_stopped" });
    assert.equal(h.state.readCurrent(), null);
});

test("a shipped card removes its workspace dependencies", async (t) => {
    const h = await setupJob(t, "ship", shipSteps);
    installModules(h.workspace);
    h.fake.resultTo = "in_pr";
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["done", "card-42:ship-1:result-1:done"]]);
    assert.equal(modulePaths(h.workspace).some(existsSync), false);
});

test("a build that moves on to validation keeps its workspace dependencies", async (t) => {
    const h = await setup(t);
    installModules(h.workspace);
    h.fake.resultTo = "validation";
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.equal(modulePaths(h.workspace).every(existsSync), true);
});

test("a red validation sent back to build keeps its workspace dependencies", async (t) => {
    const h = await setupJob(t, "validation", validationSteps);
    installModules(h.workspace);
    h.fake.outcome = "red";
    h.fake.resultTo = "build";
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["red", "card-42:validation-1:result-1:red"]]);
    assert.equal(modulePaths(h.workspace).every(existsSync), true);
});

test("a hold that lands during a red validation keeps its workspace dependencies", async (t) => {
    const h = await setupJob(t, "validation", validationSteps);
    installModules(h.workspace);
    const { promise: gate, resolve: release } = Promise.withResolvers();
    t.after(release);
    h.fake.outcome = "red";
    h.fake.resultTo = "on_hold";
    h.fake.beforeDecide = () => gate;
    const running = h.dispatcher.runOnce();
    await until(() => h.logs().some(({ event, step }) => event === "step_started" && step === validationSteps.at(-1)));
    h.fake.hold = true;
    await until(() => h.logs().some(({ event }) => event === "hold_requested"));
    release();
    await running;
    assert.deepEqual(results(h), [["red", "card-42:validation-1:result-1:red"]]);
    assert.equal(modulePaths(h.workspace).every(existsSync), true);
});

test("a result reply without details keeps the workspace dependencies", async (t) => {
    const h = await setup(t);
    installModules(h.workspace);
    writeFileSync(join(h.workspace, "fail-03-three"), "Last step failed");
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["failed", "card-42:build-1:result-1:failed"]]);
    assert.equal(modulePaths(h.workspace).every(existsSync), true);
    assert.ok(!h.logs().some(({ event }) => event === "workspace_cleanup"));
});

test("a clean-up failure logs a warning and still finishes the card", async (t) => {
    const h = await setup(t);
    writeFileSync(join(h.workspace, "fail-03-three"), "Last step failed");
    h.fake.resultTo = "build";
    // A directory where the install stamp belongs makes the first clean-up step fail.
    mkdirSync(join(h.workspace, ".nightshift", "install.sha"), { recursive: true });
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["failed", "card-42:build-1:result-1:failed"]]);
    assert.equal(h.state.readCurrent(), null);
    assert.deepEqual(h.logs().find(({ event }) => event === "card_moved").details, { outcome: "failed" });
    const warning = h.logs().find(({ event }) => event === "workspace_cleanup");
    assert.equal(warning.level, "warn");
    assert.equal(warning.details.reason, "card_stopped");
    assert.ok(warning.details.error);
});

test("a crash after the result POST is finished by the next claim", async (t) => {
    const h = await setup(t);
    installModules(h.workspace);
    writeFileSync(join(h.workspace, "fail-03-three"), "Last step failed");
    h.fake.resultTo = "build";
    const { writeManifest } = h.state;
    h.state.writeManifest = (card, threadId, value) => {
        if (!value.resultPosted) return writeManifest(card, threadId, value);
        h.state.writeManifest = writeManifest;
        throw new Error("simulated crash");
    };
    await assert.rejects(h.dispatcher.runOnce(), /simulated crash/u);
    assert.equal(h.state.readCurrent().pendingResult.outcome, "failed");
    assert.equal(modulePaths(h.workspace).some(existsSync), true);

    await h.dispatcher.runOnce();
    assert.equal(h.fake.resultRequests.length, 2);
    assert.deepEqual(results(h), [["failed", "card-42:build-1:result-1:failed"]]);
    assert.equal(modulePaths(h.workspace).some(existsSync), false);
    assert.equal(h.state.readCurrent(), null);
});

test("runOnce does not sweep workspaces", async (t) => {
    const h = await setup(t);
    await h.dispatcher.runOnce();
    assert.ok(!h.fake.calls.includes("GET /api/tasks"));
});

test("startup sweeps finished workspaces before the first claim", async (t) => {
    const h = await setup(t);
    const finished = h.state.workspaceFor(7);
    installModules(finished);
    h.fake.tasks = { build: [], validation: [], in_pr: [{ id: 7, column: "in_pr", run_status: "done" }], on_hold: [] };
    const started = h.dispatcher.start();
    try {
        await until(() => h.fake.results.size === 1);
    } finally {
        await h.dispatcher.stop();
        await started;
    }
    assert.ok(h.fake.calls.indexOf("GET /api/tasks") < h.fake.calls.indexOf("POST /api/harness/claim"));
    assert.equal(modulePaths(finished).some(existsSync), false);
    assert.equal(h.logs().find(({ event }) => event === "workspace_cleanup").details.reason, "startup_sweep");
});

test("a failed startup sweep logs a warning and the harness still starts and claims", async (t) => {
    const h = await setup(t);
    h.fake.tasksFault = 503;
    const started = h.dispatcher.start();
    try {
        await until(() => h.fake.results.size === 1);
    } finally {
        await h.dispatcher.stop();
        await started;
    }
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    const warning = h.logs().find(({ event }) => event === "workspace_cleanup");
    assert.equal(warning.level, "warn");
    assert.equal(warning.details.reason, "startup_sweep");
});

// Two projects, each with its own repo, Sonar project and app commands.
const PROJECTS = [
    { id: "alpha", repoUrl: "https://github.com/owner/alpha", sonarProjectKey: "owner_alpha", app: { testCmd: "npm run test:alpha" } },
    { id: "beta", repoUrl: "https://github.com/owner/beta", sonarProjectKey: "owner_beta", app: { testCmd: "npm run test:beta", readyPath: "/beta" } },
];

function projectsOf(h, list = PROJECTS) {
    const file = join(h.dir, "projects.json");
    writeFileSync(file, JSON.stringify({ projects: list }));
    return readProjects(h.config, { HARNESS_PROJECTS_FILE: file });
}

// A dispatcher whose fake build job records the config and the input it is given.
function projectDispatcher(h, { projects, checkHealth = async () => [], clock }) {
    const configs = [];
    const inputs = [];
    const build = JOBS.build;
    const jobs = { build: { ...build, create(args) {
        configs.push(args.config);
        const workflow = build.create(args);
        return { invoke(input, options) { inputs.push(input); return workflow.invoke(input, options); } };
    } } };
    return { dispatcher: createDispatcher({ ...h, jobs, projects, checkHealth, clock }), configs, inputs };
}

test("a claim sends the project ids when there is a projects file, and no list when there is none", async (t) => {
    const h = await setup(t);
    await projectDispatcher(h, { projects: projectsOf(h) }).dispatcher.runOnce();
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    assert.deepEqual(h.fake.claimBodies, [
        { holder: "test-harness", projects: ["alpha", "beta"] },
        { holder: "test-harness" },
    ]);
});

test("an old board's card runs with the base config when there is no projects file", async (t) => {
    const h = await setup(t);
    const { dispatcher, configs } = projectDispatcher(h, { projects: readProjects(h.config, {}) });
    await dispatcher.runOnce();
    assert.equal(configs[0], h.config);
    assert.deepEqual(h.fake.claimBodies, [{ holder: "test-harness" }]);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
});

test("an old board's card runs with the project whose repo is the env repo, when the file lists one", async (t) => {
    const h = await setup(t, { HARNESS_REPO_URL: "https://github.com/owner/alpha" });
    const { dispatcher, configs } = projectDispatcher(h, { projects: projectsOf(h) });
    await dispatcher.runOnce();
    assert.equal(configs[0].project, "alpha");
    assert.equal(configs[0].projectIsBase, true);
    assert.deepEqual(h.fake.claimBodies, [{ holder: "test-harness", projects: ["alpha", "beta"] }]);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
});

test("a card of project B runs with B's repo, Sonar and app settings, and resumes with B after a restart", async (t) => {
    const h = await setup(t);
    const projects = projectsOf(h);
    h.fake.project = { id: "beta", repo: "owner/beta" };
    const release = gateStep(h);
    t.after(release);
    const first = projectDispatcher(h, { projects });
    const started = first.dispatcher.start();
    await until(() => h.trace().includes("start 02-two"));
    const stopped = first.dispatcher.stop();
    release();
    await stopped;
    await started;
    assert.equal(h.state.readCurrent().project, "beta");
    assert.equal(first.configs.length, 1);
    const [config] = first.configs;
    assert.deepEqual([config.project, config.repo, config.sonar.projectKey], ["beta", "owner/beta", "owner_beta"]);
    assert.deepEqual([config.app.testCmd, config.app.readyPath], ["npm run test:beta", "/beta"]);

    const second = projectDispatcher(h, { projects });
    await second.dispatcher.runOnce();
    assert.equal(second.configs[0].project, "beta");
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
    assert.ok(h.logs().filter(({ card }) => card === task.id).every(({ project }) => project === "beta"));
});

test("a current.json from before projects resumes on the base config, even when the file lists projects", async (t) => {
    const h = await setup(t);
    const projects = projectsOf(h);
    h.fake.project = { id: "beta", repo: "owner/beta" };
    const release = gateStep(h);
    t.after(release);
    const first = projectDispatcher(h, { projects });
    const started = first.dispatcher.start();
    await until(() => h.trace().includes("start 02-two"));
    const stopped = first.dispatcher.stop();
    release();
    await stopped;
    await started;
    const old = h.state.readCurrent();
    delete old.project;
    delete old.projectRepo;
    delete old.module;
    h.state.writeCurrent(old);
    const second = projectDispatcher(h, { projects });
    await second.dispatcher.runOnce();
    assert.equal(second.configs[0], h.config);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
});

test("the card's board module reaches the job as its title, goal and criteria, and the input carries the whole module", async (t) => {
    const h = await setup(t);
    const module = { title: "Module", goal: "Ship it", acceptance_criteria: ["one"], sibling_tasks: [{ id: 9, title: "Sibling" }] };
    h.fake.module = module;
    const { dispatcher, inputs } = projectDispatcher(h, { projects: readProjects(h.config, {}) });
    await dispatcher.runOnce();
    assert.deepEqual(inputs[0].card.module, { title: "Module", goal: "Ship it", acceptance_criteria: ["one"] });
    assert.deepEqual(inputs[0].module, module);
    assert.equal(inputs[0].card.id, task.id);
});

test("a card without a board module gets no module", async (t) => {
    const h = await setup(t);
    const { dispatcher, inputs } = projectDispatcher(h, { projects: readProjects(h.config, {}) });
    await dispatcher.runOnce();
    assert.equal(inputs[0].module, null);
    assert.ok(!Object.hasOwn(inputs[0].card, "module"));
});

test("an unhealthy project is left out of the claim, and the other projects still claim", async (t) => {
    const h = await setup(t);
    h.fake.queued = false;
    const failures = [{ service: "github", status: 403, project: "beta" }];
    const { dispatcher } = projectDispatcher(h, { projects: projectsOf(h), checkHealth: async () => failures });
    const started = dispatcher.start();
    try {
        await until(() => h.fake.claimBodies.length > 0 && h.fake.healthReports.length > 0);
    } finally {
        await dispatcher.stop();
        await started;
    }
    for (const body of h.fake.claimBodies) assert.deepEqual(body.projects, ["alpha"]);
    assert.deepEqual(h.fake.healthReports.at(-1), { healthy: false, failures });
});

test("a project whose Sonar token is refused takes no card for half an hour, and the others go on", async (t) => {
    const h = await setup(t);
    const clock = manualClock();
    const blockers = [{ code: "credentials", step: "04-wait-analysis" }, { code: "credentials", step: "02-push" }];
    const jobs = { build: { ...JOBS.build, create: () => ({ invoke: async () => ({ outcome: "failed", remarks: "Sonar refused the scan", blocker: blockers.shift() }) }) } };
    const dispatcher = createDispatcher({ ...h, jobs, projects: projectsOf(h), checkHealth: async () => [], clock });
    h.fake.project = { id: "beta", repo: "owner/beta" };
    await dispatcher.runOnce();
    h.fake.queued = false;
    await dispatcher.runOnce();
    clock.advance(30 * MINUTE);
    h.fake.queued = true;
    await dispatcher.runOnce();
    h.fake.queued = false;
    await dispatcher.runOnce();
    assert.deepEqual(h.fake.claimBodies.map(({ projects }) => projects), [["alpha", "beta"], ["alpha"], ["alpha", "beta"], ["alpha", "beta"]]);
    const held = h.logs().filter(({ details }) => details?.reason === "project_held");
    assert.deepEqual(held.map(({ project, details }) => [project, details.until]), [["beta", iso(START + 30 * MINUTE)]]);
});

test("no project is claimed when every project is unhealthy", async (t) => {
    const h = await setup(t);
    h.fake.queued = false;
    const failures = [{ service: "github", status: 403, project: "alpha" }, { service: "github", status: 404, project: "beta" }];
    const { dispatcher } = projectDispatcher(h, { projects: projectsOf(h), checkHealth: async () => failures });
    const started = dispatcher.start();
    try {
        await until(() => h.fake.healthReports.length > 0);
        await delay(30);
    } finally {
        await dispatcher.stop();
        await started;
    }
    assert.deepEqual(h.fake.claimBodies, []);
});

test("no project is claimed when a failure is shared by all projects", async (t) => {
    const h = await setup(t);
    h.fake.queued = false;
    const failures = [{ service: "sonar", status: 401 }];
    const { dispatcher } = projectDispatcher(h, { projects: projectsOf(h), checkHealth: async () => failures });
    const started = dispatcher.start();
    try {
        await until(() => h.fake.healthReports.length > 0);
        await delay(30);
    } finally {
        await dispatcher.stop();
        await started;
    }
    assert.deepEqual(h.fake.claimBodies, []);
    assert.deepEqual(h.fake.healthReports.at(-1), { healthy: false, failures });
});

const clockAt = (iso) => ({ now: () => Date.parse(iso) });

// The card's workspace is removed first, so a workspace made by the run shows up. Without `fromFile`, the harness has no projects file.
async function blockedCard(t, project, { fromFile = true, clock } = {}) {
    const h = await setup(t);
    const projects = fromFile ? projectsOf(h) : readProjects(h.config, {});
    rmSync(h.workspace, { recursive: true, force: true });
    h.fake.project = project;
    const { dispatcher, configs } = projectDispatcher(h, { projects, clock });
    await dispatcher.runOnce();
    return { h, configs };
}

test("a card of a project missing from the file fails with a repo_setup blocker, before any workspace or job work", async (t) => {
    const { h, configs } = await blockedCard(t, { id: "gamma", repo: "owner/gamma" }, { clock: clockAt("2026-12-22T10:00:00.000Z") });
    assert.deepEqual(configs, []);
    assert.equal(existsSync(h.workspace), false);
    assert.deepEqual(h.trace(), []);
    assert.equal(h.state.readManifest(task.id, "build-1").jobVersion, undefined);
    const [body] = h.fake.resultRequests;
    assert.equal(body.outcome, "failed");
    assert.equal(body.job, "build");
    assert.equal(body.remarks, `This card's project "gamma" is not set up on the harness. Add it to projects.json, then run the card again.`);
    assert.deepEqual(body.blocker, { code: "repo_setup", detail: body.remarks });
    assert.deepEqual(results(h), [["failed", "card-42:build-1:blocked-2026-12-22T10:00:00.000Z:failed"]]);
    assert.equal(h.state.readCurrent(), null);
});

test("a card whose repo differs from its project's repo fails with a repo_setup blocker, before any workspace or job work", async (t) => {
    const { h, configs } = await blockedCard(t, { id: "beta", repo: "owner/elsewhere" }, { clock: clockAt("2026-12-22T10:00:00.000Z") });
    assert.deepEqual(configs, []);
    assert.equal(existsSync(h.workspace), false);
    assert.deepEqual(h.trace(), []);
    const [body] = h.fake.resultRequests;
    assert.equal(body.remarks, `The board and the harness disagree about the repo of project "beta". Fix the project's repo, then run the card again.`);
    assert.deepEqual(body.blocker, { code: "repo_setup", detail: body.remarks });
    assert.deepEqual(results(h), [["failed", "card-42:build-1:blocked-2026-12-22T10:00:00.000Z:failed"]]);
});

test("a blocked card's result key changes with each claim, so a later claim of the same attempt is not a replay", async (t) => {
    const h = await setup(t);
    const projects = projectsOf(h);
    h.fake.project = { id: "gamma", repo: "owner/gamma" };
    const first = projectDispatcher(h, { projects, clock: clockAt("2026-12-22T10:00:00.000Z") });
    await first.dispatcher.runOnce();
    h.fake.queued = true;
    const second = projectDispatcher(h, { projects, clock: clockAt("2026-12-22T11:00:00.000Z") });
    await second.dispatcher.runOnce();
    assert.deepEqual(results(h), [
        ["failed", "card-42:build-1:blocked-2026-12-22T10:00:00.000Z:failed"],
        ["failed", "card-42:build-1:blocked-2026-12-22T11:00:00.000Z:failed"],
    ]);
    assert.equal(h.fake.resultRequests.length, 2);
});

test("without a projects file, a card whose project has no repo from the board fails as an unknown project", async (t) => {
    const { h, configs } = await blockedCard(t, { id: "gamma" }, { fromFile: false });
    assert.deepEqual(configs, []);
    assert.equal(existsSync(h.workspace), false);
    const [body] = h.fake.resultRequests;
    assert.equal(body.remarks, `This card's project "gamma" is not set up on the harness. Add it to projects.json, then run the card again.`);
    assert.deepEqual(body.blocker, { code: "repo_setup", detail: body.remarks });
});

test("without a projects file, a card of the env repo's project runs with the env settings and its project id", async (t) => {
    const h = await setup(t);
    h.fake.project = { id: "todo", repo: h.config.repo };
    const { dispatcher, configs } = projectDispatcher(h, { projects: readProjects(h.config, {}) });
    await dispatcher.runOnce();
    assert.equal(configs[0].project, "todo");
    assert.equal(configs[0].repo, h.config.repo);
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
});

test("without a projects file, a card whose repo differs from the env repo is still refused by the repo check", async (t) => {
    const { h, configs } = await blockedCard(t, { id: "todo", repo: "owner/elsewhere" }, { fromFile: false, clock: clockAt("2026-12-22T10:00:00.000Z") });
    assert.deepEqual(configs, []);
    const [body] = h.fake.resultRequests;
    assert.equal(body.remarks, `The board and the harness disagree about the repo of project "todo". Fix the project's repo, then run the card again.`);
    assert.deepEqual(body.blocker, { code: "repo_setup", detail: body.remarks });
});

test("a card that runs again gets rid of moved node_modules folders before its first step", async (t) => {
    let seen;
    const h = await setupProducing(t, async () => {
        seen = readdirSync(join(h.workspace, ".nightshift"));
        return { outcome: "done" };
    });
    mkdirSync(join(h.workspace, ".nightshift", "node_modules-old", "pkg"), { recursive: true });
    writeFileSync(join(h.workspace, ".nightshift", "node_modules-old", "pkg", "index.js"), "code");
    writeFileSync(join(h.workspace, ".nightshift", "keep.txt"), "kept");
    await h.dispatcher.runOnce();
    assert.deepEqual(seen, ["keep.txt"]);
});

test("a leftover that cannot be cleared is logged, and the card still runs its job", async (t) => {
    const h = await setup(t);
    writeFileSync(join(h.workspace, ".nightshift"), "a file where the state folder should be");
    await h.dispatcher.runOnce();
    const recovery = h.logs().find(({ event, details }) => event === "recovery" && details?.reason === "leftovers_not_cleared");
    assert.equal(recovery?.level, "warn");
    assert.equal(recovery?.details.error, "Unable to reap stale Tirion process group");
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
});

test("an unstoppable Tirion rejects start(), keeps current.json, releases the lock, and posts no result", async (t) => {
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-decide"]);
    h.fake.beforeStep = (step) => {
        if (step === "02-two") throw new UnstoppableProcessError();
    };
    await assert.rejects(h.dispatcher.start(), UnstoppableProcessError);
    assert.equal(h.state.readCurrent()?.threadId, "build-1");
    assert.equal(existsSync(join(h.dir, "state", "harness.pid")), false);
    assert.equal(h.fake.resultRequests.length, 0);
    assert.ok(h.logs().some(({ event, details }) => event === "recovery" && details?.reason === "tirion_unstoppable"));
});

test("a card that starts clears the stale Git locks of its repository and logs how many it removed", async (t) => {
    const h = await setup(t);
    const gitDir = join(h.workspace, ".git");
    mkdirSync(join(gitDir, "refs", "heads"), { recursive: true });
    writeFileSync(join(gitDir, "index.lock"), "");
    writeFileSync(join(gitDir, "refs", "heads", "agent-task-42.lock"), "");
    await h.dispatcher.runOnce();
    assert.equal(existsSync(join(gitDir, "index.lock")), false);
    assert.equal(existsSync(join(gitDir, "refs", "heads", "agent-task-42.lock")), false);
    const recovery = h.logs().find(({ event, details }) => event === "recovery" && details?.reason === "stale_git_lock");
    assert.deepEqual(recovery?.details, { reason: "stale_git_lock", count: 2 });
    assert.deepEqual(results(h), [["done", "card-42:build-1:result-1:done"]]);
});

test("an unstoppable Tirion thrown inside an Omega task reaches the dispatcher as the same error", async (t) => {
    const h = await setup(t);
    const unstoppable = new UnstoppableProcessError();
    const step = omegaTask("01-one", async () => { throw unstoppable; });
    const job = {
        VERSION: "fake-v1", STEPS: ["01-one"],
        create({ journal }) {
            return entrypoint({ name: "build", journal }, async () => step());
        },
    };
    h.dispatcher = createDispatcher({ ...h, checkHealth: async () => [], jobs: { build: job } });
    await assert.rejects(h.dispatcher.start(), (error) => error === unstoppable);
    assert.equal(h.fake.resultRequests.length, 0);
});

test("an unstoppable Tirion exits the harness with code 1 even while its child handle is open", { timeout: 20_000 }, async (t) => {
    let pidFile;
    // After hooks run in registration order: this must run before setup() removes the workspace that holds the pid file.
    t.after(() => {
        if (!pidFile || !existsSync(pidFile)) return;
        try {
            process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
        } catch (error) {
            if (error.code !== "ESRCH") throw error;
        }
    });
    const api = await setupHealthApis(t);
    const h = await setup(t, api.env);
    pidFile = join(h.workspace, "unstoppable.pid");
    const { exited } = startChild(t, h, api, "./fixtures/unstoppable-jobs.js");
    const [code] = await exited;
    assert.equal(code, 1);
    assert.ok(existsSync(pidFile));
    assert.ok(h.logs().some(({ event, details }) => event === "recovery" && details?.reason === "tirion_unstoppable"));
    assert.equal(h.fake.resultRequests.length, 0);
});

// The wait tests run on a clock that the test moves by hand, so no test sleeps.
const START = Date.parse("2026-12-22T10:00:00.000Z");
const MINUTE = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const noUsage = async () => null;
const limitError = () => new ModelProviderHttpError("Model provider opencode failed: 402 payment required", 402);
const networkError = () => new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });

function manualClock() {
    let now = START;
    return { now: () => now, advance: (ms) => { now += ms; } };
}

// Runs the dispatcher on the manual clock in half-minute steps, until the clock reaches `end`.
async function runUntil(h, clock, end) {
    while (clock.now() < end) {
        clock.advance(30_000);
        await h.dispatcher.runOnce();
    }
}

test("a usage limit waits the card: no claim until the reset, a waiting status each minute, then the same thread resumes", async (t) => {
    const clock = manualClock();
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage: noUsage });
    const ran = [];
    let limits = 1;
    h.fake.beforeStep = (step) => {
        ran.push(step);
        if (step === "02-two" && limits-- > 0) throw limitError();
    };
    await h.dispatcher.runOnce();
    const [waiting] = h.fake.results.values();
    assert.equal(waiting.outcome, "waiting");
    assert.deepEqual(waiting.wait, { code: "usage_limit", resume_at: iso(START + 15 * MINUTE) });
    assert.deepEqual(h.fake.statuses, [{ state: "waiting", code: "usage_limit", resume_at: iso(START + 15 * MINUTE), since: iso(START) }]);
    assert.ok(existsSync(h.workspace), "a waiting card keeps its workspace");

    const claims = h.fake.claims;
    await runUntil(h, clock, START + 14 * MINUTE);
    assert.equal(h.fake.claims, claims, "no card is claimed while the wait holds");
    assert.equal(h.fake.statuses.filter(({ state }) => state === "waiting").length, 15, "waiting is repeated every minute");

    clock.advance(MINUTE);
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    assert.equal(h.fake.statuses.at(-1).state, "running");
    assert.deepEqual([...h.fake.results.values()].map(({ outcome }) => outcome), ["waiting", "done"]);
    assert.deepEqual(ran, ["01-one", "02-two", "02-two"], "the finished step is not run again");
    assert.ok(h.logs().some(({ event, step }) => event === "step_replayed" && step === "01-one"));
    assert.deepEqual(h.logs().find(({ event }) => event === "wait_ended").details, { code: "usage_limit", waited_ms: 15 * MINUTE, reason: "time" });
    assert.equal(h.logs().filter(({ event }) => event === "wait_started").length, 1);
});

test("two usage limits in a row wait 15 and then 30 minutes, and each result has its own key", async (t) => {
    const clock = manualClock();
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage: noUsage });
    let limits = 2;
    h.fake.beforeStep = (step) => {
        if (step === "02-two" && limits-- > 0) throw limitError();
    };
    await h.dispatcher.runOnce();
    clock.advance(15 * MINUTE);
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    const [, second] = h.fake.results.values();
    assert.deepEqual(second.wait, { code: "usage_limit", resume_at: iso(START + 45 * MINUTE) });
    clock.advance(30 * MINUTE);
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    assert.deepEqual([...h.fake.results.values()].map(({ outcome }) => outcome), ["waiting", "waiting", "done"]);
    assert.equal(new Set(h.fake.results.keys()).size, 3);
});

test("a restart in the middle of a wait keeps the saved wait, and the board is told it is waiting", async (t) => {
    const clock = manualClock();
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage: noUsage });
    h.fake.beforeStep = (step) => {
        if (step === "02-two") throw limitError();
    };
    await h.dispatcher.runOnce();
    const saved = h.state.readWait();
    clock.advance(5 * MINUTE);
    const restarted = createDispatcher({ ...h, checkHealth: async () => [], clock, usage: noUsage });
    const claims = h.fake.claims;
    const started = restarted.start();
    await until(() => h.fake.statuses.length === 2);
    assert.deepEqual(h.fake.statuses[1], { state: "waiting", code: "usage_limit", resume_at: saved.resumeAt, since: saved.since });
    assert.deepEqual(h.state.readWait(), saved, "the restart does not move the wait");
    assert.equal(h.fake.claims, claims, "no claim while the restarted harness waits");
    await restarted.stop();
    await started;
});

test("a start says running, since the last line of the run log before it", async (t) => {
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"]);
    h.log.info("idle");
    const [previous] = h.logs().slice(-1);
    const started = h.dispatcher.start();
    await until(() => h.fake.statuses.length >= 1);
    assert.deepEqual(h.fake.statuses[0], { state: "running", since: previous.ts });
    await h.dispatcher.stop();
    await started;
});

test("after a kill in a silent step, the start says running since the last saved time, not the last log line", async (t) => {
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"]);
    h.log.info("idle");
    const killed = new Date(Date.parse(h.logs().at(-1).ts) + 9 * MINUTE).toISOString();
    h.state.writeAlive(killed);
    const started = h.dispatcher.start();
    await until(() => h.fake.statuses.length >= 1);
    assert.deepEqual(h.fake.statuses[0], { state: "running", since: killed });
    await h.dispatcher.stop();
    await started;
});

test("the alive time is saved at the start and every five seconds until the harness stops", async (t) => {
    const clock = manualClock();
    const ticks = [];
    const cleared = [];
    const timers = {
        setTimeout, clearTimeout,
        setInterval(callback, ms) {
            if (ms !== 5_000) return setInterval(callback, ms);
            ticks.push(callback);
            return "alive";
        },
        clearInterval(timer) {
            if (timer === "alive") cleared.push(timer);
            else clearInterval(timer);
        },
    };
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, timers });
    const started = h.dispatcher.start();
    await until(() => h.fake.statuses.length >= 1);
    assert.equal(h.state.readAlive(), iso(START));
    clock.advance(5_000);
    ticks[0]();
    assert.equal(h.state.readAlive(), iso(START + 5_000));
    h.state.writeAlive = () => { throw new Error("no space left"); };
    assert.doesNotThrow(ticks[0]);
    await h.dispatcher.stop();
    await started;
    assert.deepEqual([ticks.length, cleared.length], [1, 1]);
});

test("an OpenCode limit ends early when its usage address shows no limit, asked once an hour", async (t) => {
    const clock = manualClock();
    const asked = [];
    const usage = async () => {
        asked.push(clock.now());
        return asked.length === 1 ? { limited: true, resumeAt: START + 3 * 60 * MINUTE } : { limited: false };
    };
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage });
    let limits = 1;
    h.fake.beforeStep = (step) => {
        if (step === "02-two" && limits-- > 0) throw limitError();
    };
    await h.dispatcher.runOnce();
    const [waiting] = h.fake.results.values();
    // The usage check hands over the resume time it has already worked out, so the wait takes it as it is.
    assert.deepEqual(waiting.wait, { code: "usage_limit", resume_at: iso(START + 3 * 60 * MINUTE) });
    await runUntil(h, clock, START + 60 * MINUTE - 30_000);
    assert.deepEqual(asked, [START], "the usage address is not asked again before an hour");
    clock.advance(30_000);
    h.fake.queued = true;
    await h.dispatcher.runOnce();
    assert.deepEqual(asked, [START, START + 60 * MINUTE]);
    assert.equal(h.logs().find(({ event }) => event === "wait_ended").details.reason, "limit_reset");
    assert.deepEqual([...h.fake.results.values()].map(({ outcome }) => outcome), ["waiting", "done"]);
});

test("outages wait 1, 2, 5, 10 and 15 minutes, and a sixth failure in a row fails the card while every service answers", async (t) => {
    const clock = manualClock();
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage: noUsage });
    h.fake.beforeStep = (step) => {
        if (step === "02-two") throw networkError();
    };
    await h.dispatcher.runOnce();
    for (const minutes of [1, 2, 5, 10, 15]) {
        clock.advance(minutes * MINUTE);
        h.fake.queued = true;
        await h.dispatcher.runOnce();
    }
    const saved = [...h.fake.results.values()];
    assert.deepEqual(saved.map(({ outcome }) => outcome), ["waiting", "waiting", "waiting", "waiting", "waiting", "failed"]);
    assert.deepEqual(saved.slice(0, 5).map(({ wait }) => wait.code), Array(5).fill("network"));
    assert.deepEqual(saved.slice(0, 5).map(({ wait }) => wait.resume_at), [1, 3, 8, 18, 33].map((minutes) => iso(START + minutes * MINUTE)));
    assert.equal(saved[5].remarks, "Kept failing with a connection error, although every service answers: fetch failed");
    assert.equal(h.state.readWait(), null, "the streak ends with the card");
});

test("a card that fails after its outage waits carries a blocker, with its remarks as the detail", async (t) => {
    const clock = manualClock();
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage: noUsage });
    h.fake.beforeStep = (step) => {
        if (step === "02-two") throw networkError();
    };
    await h.dispatcher.runOnce();
    for (const minutes of [1, 2, 5, 10, 15]) {
        clock.advance(minutes * MINUTE);
        h.fake.queued = true;
        await h.dispatcher.runOnce();
    }
    const failed = [...h.fake.results.values()].at(-1);
    assert.equal(failed.outcome, "failed");
    assert.deepEqual(failed.blocker, { code: "other", detail: failed.remarks });
});

test("a result that could not be posted is posted again with its wait, and the wait starts only then", async (t) => {
    const clock = manualClock();
    const h = await setupJob(t, "build", ["01-one", "02-two", "03-three"], { clock, usage: noUsage });
    h.fake.beforeStep = (step) => {
        if (step === "02-two") throw limitError();
    };
    h.fake.faults.set("result", [503, 503, 503]);
    await assert.rejects(h.dispatcher.runOnce(), /Board HTTP 503/);
    assert.ok(h.state.readCurrent().pendingWait, "the wait is kept with the unposted result");
    assert.equal(h.state.readWait(), null, "no wait starts before the board has the result");
    await h.dispatcher.runOnce();
    assert.equal([...h.fake.results.values()][0].outcome, "waiting");
    assert.equal(h.state.readWait().active, true);
    assert.equal(h.fake.statuses.at(-1).state, "waiting");
});

const GiB = 1024 ** 3;

test("a short disk takes no card until a sweep of the finished workspaces frees enough space", async (t) => {
    const h = await setup(t);
    const stale = join(h.state.workspaceFor(7), "node_modules");
    mkdirSync(stale, { recursive: true });
    h.fake.tasks = { on_hold: [{ id: 7, run_status: "needs_you" }] };
    const dispatcher = createDispatcher({ ...h, jobs: JOBS, checkHealth: async () => [], measureDisk: async () => existsSync(stale) ? GiB : 3 * GiB });

    await dispatcher.runOnce();

    assert.equal(existsSync(stale), false);
    assert.equal(h.fake.claims, 1);
    assert.equal(h.fake.results.size, 1);
    const entries = h.logs();
    assert.deepEqual(entries.filter(({ event }) => event.startsWith("disk_")).map(({ event, level }) => [event, level]), [
        ["disk_low", "error"], ["disk_ok", "info"],
    ]);
    assert.equal(entries.find(({ event }) => event === "workspace_cleanup").details.reason, "disk_sweep");
});

test("a disk that stays short takes no card and is swept once, and claiming resumes when space returns", async (t) => {
    const h = await setup(t);
    let free = GiB;
    const dispatcher = createDispatcher({ ...h, jobs: JOBS, checkHealth: async () => [], measureDisk: async () => free });
    const sweeps = () => h.fake.calls.filter((call) => call === "GET /api/tasks").length;

    await dispatcher.runOnce();
    await dispatcher.runOnce();
    assert.equal(h.fake.claims, 0);
    assert.equal(sweeps(), 1);
    assert.equal(h.logs().filter(({ event }) => event === "disk_low").length, 1);

    free = 3 * GiB;
    await dispatcher.runOnce();
    assert.equal(h.fake.claims, 1);
    assert.equal(sweeps(), 1);
    assert.equal(h.logs().filter(({ event }) => event === "disk_ok").length, 1);
});

test("the board hears of a short disk and of its recovery at once, not at the next health interval", async (t) => {
    const h = await setup(t);
    let free = 3 * GiB;
    // Only a disk change may end the monitor's wait: the hourly and five-minute timers never fire in this test.
    const timers = { setInterval, clearInterval, clearTimeout, setTimeout(callback, ms) { return ms >= 60_000 ? {} : setTimeout(callback, ms); } };
    const dispatcher = createDispatcher({ ...h, jobs: JOBS, checkHealth: async () => [], measureDisk: async () => free, timers });
    const started = dispatcher.start();
    try {
        await until(() => h.fake.healthReports.length === 1);
        assert.deepEqual(h.fake.healthReports, [{ healthy: true, failures: [] }]);

        free = GiB;
        await until(() => h.fake.healthReports.length === 2);
        assert.deepEqual(h.fake.healthReports[1], { healthy: false, failures: [{ service: "disk", status: "low_space" }] });

        free = 3 * GiB;
        await until(() => h.fake.healthReports.length === 3);
        assert.deepEqual(h.fake.healthReports[2], { healthy: true, failures: [] });
    } finally {
        await dispatcher.stop();
        await started;
    }
});

// The fake card's project, with the Sonar and GitHub settings that a gate report reads.
const gateProject = {
    ids: null,
    configFor: () => ({
        project: "alpha", repo: "owner/alpha", githubToken: "mock-gate-github", baseBranch: "main", integrationBranch: "agent/integration",
        sonar: { token: "mock-gate-sonar", projectKey: "alpha-key", baseUrl: "https://sonar.example" },
        sonarPoll: { intervalMs: 5, timeoutMs: 60_000 },
    }),
};

// The gate reads never reach the network: the integration analysis waits until the reporter is shut down.
function gateReads({ sonarFails = false } = {}) {
    const reads = { sonar: 0, waits: [] };
    return {
        reads,
        gateOptions: {
            makeGitHub: () => ({ async findPull() { return { number: 8, head: { sha: "c".repeat(40) } }; } }),
            makeSonar: () => {
                reads.sonar += 1;
                if (sonarFails) throw new Error("Sonar client broken");
                return { async projectGate() { return { status: "OK", conditions: [] }; } };
            },
            waitFor: (options) => new Promise((_, reject) => {
                reads.waits.push(options.pr);
                options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
            }),
        },
    };
}

test("a shipped card is done before its gate report has any analysis, so the report never holds up the card", async (t) => {
    const { reads, gateOptions } = gateReads();
    const h = await setupJob(t, "ship", shipSteps, { projects: gateProject, gateOptions });
    h.fake.resultTo = "in_pr";
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["done", "card-42:ship-1:result-1:done"]]);
    assert.equal(reads.sonar, 1);
    await until(() => reads.waits.length === 1);
    await h.dispatcher.stop();
});

test("a build that is done starts no gate report", async (t) => {
    const { reads, gateOptions } = gateReads();
    const h = await setupJob(t, "build", shipSteps, { projects: gateProject, gateOptions });
    await h.dispatcher.runOnce();
    assert.equal(results(h).length, 1);
    assert.equal(reads.sonar, 0);
});

test("a gate report that fails is logged as a warning, and the shipped card stays done", async (t) => {
    const { gateOptions } = gateReads({ sonarFails: true });
    const h = await setupJob(t, "ship", shipSteps, { projects: gateProject, gateOptions: { ...gateOptions, makeGitHub: () => { throw new Error("GitHub client broken"); } } });
    h.fake.resultTo = "in_pr";
    await h.dispatcher.runOnce();
    assert.deepEqual(results(h), [["done", "card-42:ship-1:result-1:done"]]);
    await until(() => h.logs().filter(({ details }) => details?.reason === "gate_report_failed").length === 2);
});

// A one-step job whose step returns what `produce` returns, or throws it, so a test can post any result shape.
async function setupProducing(t, produce) {
    const h = await setup(t);
    h.fake.job = "probe";
    const step = loggedStep("01-probe", produce);
    const job = {
        VERSION: "probe-v1", STEPS: ["01-probe"],
        create({ journal }) {
            return entrypoint({ name: "probe", journal }, () => step());
        },
    };
    h.dispatcher = createDispatcher({ ...h, checkHealth: async () => [], jobs: { probe: job } });
    return h;
}

test("a failed result without a blocker posts other, with its remarks as the detail", async (t) => {
    const h = await setupProducing(t, async () => ({ outcome: "failed", remarks: "Boom" }));
    await h.dispatcher.runOnce();
    assert.deepEqual([...h.fake.results.values()].map(({ outcome, blocker }) => [outcome, blocker]),
        [["failed", { code: "other", detail: "Boom" }]]);
});

test("a blocker posts its scrubbed detail, step and web links, and an unknown code posts other", async (t) => {
    const blocker = { code: "made_up", detail: `Token ${token} leaked`, step: "05-probe",
        links: [{ label: "Pull request", url: "https://github.example/pull/7" }, { label: "Script", url: "javascript:void(0)" }] };
    const h = await setupProducing(t, async () => ({ outcome: "failed", remarks: "Stopped", blocker }));
    await h.dispatcher.runOnce();
    assert.deepEqual([...h.fake.results.values()].map((body) => body.blocker), [{
        code: "other", detail: "Token [redacted] leaked", step: "05-probe",
        links: [{ label: "Pull request", url: "https://github.example/pull/7" }],
    }]);
});

test("a command that runs past its limit posts timed_out with its message", async (t) => {
    const h = await setupProducing(t, async () => {
        throw new CommandTimeoutError("Dependency install", 200);
    });
    await h.dispatcher.runOnce();
    const message = "Dependency install was stopped after 200 ms";
    assert.deepEqual([...h.fake.results.values()].map(({ outcome, remarks, blocker }) => [outcome, remarks, blocker]),
        [["failed", message, { code: "timed_out", detail: message }]]);
});

test("a red result posts the Sonar gate it has, and posts none for an unknown or missing gate", async (t) => {
    const failed = await setupProducing(t, async () => ({ outcome: "red", remarks: "Fix it", gate: "failed" }));
    await failed.dispatcher.runOnce();
    assert.deepEqual([...failed.fake.results.values()].map(({ outcome, gate }) => [outcome, gate]), [["red", "failed"]]);
    for (const extra of [{ gate: "maybe" }, {}]) {
        const none = await setupProducing(t, async () => ({ outcome: "red", remarks: "Fix it", ...extra }));
        await none.dispatcher.runOnce();
        assert.deepEqual([...none.fake.results.values()].map((body) => "gate" in body), [false]);
    }
});
