import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRunLog, RUN_EVENTS } from "../lib/run-log.js";
import { AnalysisTimeoutError, isSettledGate, settledGate, waitForAnalysis } from "../lib/sonar-wait.js";

const token = "fixture-sonar-private-value";
const projectKey = "acme & project/main";
const pr = 17;
const sha = "current-pr-head";
const stale = "previous-pr-head";
const list = "/api/project_pull_requests/list";
const ce = "/api/ce/component";

const pull = (revision, gate, key = String(pr)) => ({ key, commit: { sha: revision }, status: { qualityGateStatus: gate } });
const pullList = (...pullRequests) => ({ json: { pullRequests } });
const task = (revision, status = "SUCCESS") => ({ json: { current: { status, revision } } });

async function fixture(t, route) {
    const dir = mkdtempSync(join(tmpdir(), "harness-sonar-"));
    const file = join(dir, "run-log.jsonl");
    const log = createRunLog({ file, sha });
    const calls = [];
    const failures = [];
    const server = createServer((req, res) => {
        try {
            const url = new URL(req.url, "http://127.0.0.1");
            const call = { method: req.method, url, headers: req.headers };
            calls.push(call);
            const reply = route(call, res);
            if (!reply) return;
            if (reply.disconnect) {
                req.socket.destroy();
                return;
            }
            res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
            res.end(reply.text ?? JSON.stringify(reply.json));
        } catch (error) {
            failures.push(error);
            res.destroy();
        }
    });
    t.after(async () => {
        try {
            await new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections();
            });
            assert.deepEqual(failures, []);
            assert.ok(calls.length > 0);
            for (const { method, url, headers } of calls) {
                assert.equal(method, "GET");
                assert.equal(headers.authorization, `Bearer ${token}`);
                assert.ok(!url.href.includes(token));
                const query = Object.fromEntries(url.searchParams);
                if (url.pathname === list) assert.deepEqual(query, { project: projectKey });
                else {
                    assert.equal(url.pathname, ce);
                    assert.deepEqual(query, { component: projectKey, pullRequest: String(pr) });
                }
            }
            const text = readFileSync(file, "utf8");
            assert.ok(!text.includes(token));
            const lines = text.trim().split("\n").map((line) => JSON.parse(line));
            assert.equal(lines[0].event, "step_started");
            assert.match(lines.at(-1).event, /^step_(succeeded|failed)$/u);
            for (const entry of lines) {
                assert.ok(Number.isFinite(Date.parse(entry.ts)));
                assert.equal(entry.sha, sha);
                assert.ok(RUN_EVENTS.includes(entry.event));
            }
        } finally {
            rmSync(dir, { force: true, recursive: true });
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const run = async (options) => {
        log.info("step_started", { step: "sonar" });
        try {
            const result = await waitForAnalysis({ token, baseUrl, projectKey, pr, sha, log, ...options });
            log.info("step_succeeded", { step: "sonar" });
            return result;
        } catch (error) {
            log.error("step_failed", { step: "sonar", details: { error: error.message, status: error.status } });
            throw error;
        }
    };
    const entries = () => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { run, calls, entries };
}

function fakeTime() {
    let now = 0;
    const delays = [];
    return {
        delays,
        clock: () => now,
        async sleep(ms, { signal }) {
            assert.ok(signal instanceof AbortSignal);
            signal.throwIfAborted();
            delays.push(ms);
            now += ms;
        },
    };
}

test("list must report a gate for the exact PR key and SHA; a red gate still means analyzed", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const replies = [pullList(pull(sha, "OK", "90"), pull(stale, "OK"), pull(sha, undefined)), task(stale), pullList(pull(sha, "ERROR", pr))];
    const { run, calls } = await fixture(t, () => replies.shift());
    await run({ clock, sleep });
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce, list]);
    assert.deepEqual(delays, [30_000]);
});

test("CE fallback accepts only current SUCCESS for the requested revision, even if list is missing", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const tasks = [task(sha, "IN_PROGRESS"), task(stale), task(sha)];
    const { run, calls } = await fixture(t, ({ url }) => url.pathname === list ? { status: 404 } : tasks.shift());
    await run({ intervalMs: 20, clock, sleep });
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce, list, ce, list, ce]);
    assert.deepEqual(delays, [20, 20]);
});

test("the logical deadline caps sleep and never accepts stale list or CE data", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const { run, calls } = await fixture(t, ({ url }) => url.pathname === list ? pullList(pull(stale, "OK")) : task(stale));
    await assert.rejects(run({ intervalMs: 300, timeoutMs: 500, clock, sleep }), AnalysisTimeoutError);
    assert.deepEqual(delays, [300, 200]);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce, list, ce]);
});

test("5xx, rate-limit and socket errors are retried on later polls without logging response data", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const replies = [{ status: 503, text: token }, { status: 429, text: token }, { disconnect: true }, pullList(pull(sha, "OK"))];
    const { run, calls, entries } = await fixture(t, ({ headers }) => replies[Number(headers["x-fixture-poll"]) - 1]);
    let attempts = 0;
    const sonarFetch = (url, opts) => fetch(url, {
        ...opts, headers: { ...opts.headers, Authorization: `Bearer ${token}`, "X-Fixture-Poll": String(++attempts) },
    });
    await run({ token: undefined, sonarFetch, intervalMs: 25, clock, sleep });
    assert.equal(attempts, 4);
    assert.ok(calls.every(({ url }) => url.pathname === list));
    assert.deepEqual(delays, [25, 25, 25]);
    const retries = entries().filter(({ event }) => event === "recovery");
    assert.deepEqual(retries.map(({ level, details }) => [level, details.status]), [["warn", 503], ["warn", 429], ["warn", undefined]]);
    assert.ok(retries.every(({ details }) => details.reason === "sonar_poll_retry"));
});

test("a fatal 4xx from CE is not retried or exposed verbatim", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const { run, calls } = await fixture(t, ({ url }) => url.pathname === list ? pullList() : { status: 403, text: token });
    await assert.rejects(run({ clock, sleep }), { status: 403, message: "Sonar api/ce/component: HTTP 403" });
    assert.deepEqual(delays, []);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce]);
});

function hangingRoute() {
    const started = Promise.withResolvers();
    const closed = Promise.withResolvers();
    return {
        started: started.promise, closed: closed.promise,
        route(_call, res) {
            res.once("close", closed.resolve);
            started.resolve();
        },
    };
}

test("external abort cancels an in-flight HTTP request", { timeout: 5000 }, async (t) => {
    const { started, closed, route } = hangingRoute();
    const controller = new AbortController();
    const { run, calls } = await fixture(t, route);
    const result = run({ signal: controller.signal });
    await started;
    controller.abort();
    await assert.rejects(result, { name: "AbortError" });
    await closed;
    assert.equal(calls.length, 1);
});

test("a real timeout covers a hanging transport even when its promise ignores abort", { timeout: 5000 }, async (t) => {
    const { started, closed, route } = hangingRoute();
    const { run, calls } = await fixture(t, route);
    let requestSignal;
    const sonarFetch = (url, opts) => {
        requestSignal = opts.signal;
        void fetch(url, opts).catch(() => {});
        return new Promise(() => {});
    };
    const result = run({ timeoutMs: 300, clock: () => 0, sonarFetch });
    await Promise.all([started, assert.rejects(result, AnalysisTimeoutError)]);
    await closed;
    assert.equal(requestSignal.aborted, true);
    assert.equal(calls.length, 1);
});

test("check runs only after an unsuccessful Sonar poll, and a matching Sonar list never consults it", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const replies = [pullList(), task(stale), pullList(pull(sha, "OK"))];
    const { run, calls } = await fixture(t, () => replies.shift());
    const seen = [];
    const check = (signal) => {
        seen.push(signal instanceof AbortSignal);
        return undefined;
    };
    assert.equal(await run({ clock, sleep, check }), undefined);
    assert.deepEqual(seen, [true]);
    assert.deepEqual(delays, [30_000]);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce, list]);
});

test("a defined check result ends the wait and is returned without another poll", async (t) => {
    const { clock, sleep, delays } = fakeTime();
    const replies = [pullList(), task(stale)];
    const { run, calls } = await fixture(t, () => replies.shift());
    assert.deepEqual(await run({ clock, sleep, check: async () => ({ status: "conflict" }) }), { status: "conflict" });
    assert.deepEqual(delays, []);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce]);
});

test("a matching Sonar list ends the wait before check is consulted", async (t) => {
    const { clock, sleep } = fakeTime();
    const { run, calls } = await fixture(t, () => pullList(pull(sha, "OK")));
    assert.equal(await run({ clock, sleep, check: () => assert.fail("check must not run") }), undefined);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list]);
});

test("external abort interrupts a check that never settles", { timeout: 5000 }, async (t) => {
    const { run, calls } = await fixture(t, ({ url }) => (url.pathname === list ? pullList() : task(stale)));
    const controller = new AbortController();
    const checking = Promise.withResolvers();
    const check = (signal) => {
        checking.resolve(signal);
        return new Promise(() => {});
    };
    const result = run({ check, signal: controller.signal });
    const signal = await checking.promise;
    controller.abort();
    await assert.rejects(result, { name: "AbortError" });
    assert.equal(signal.aborted, true);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce]);
});

test("the deadline interrupts a check that never settles", { timeout: 5000 }, async (t) => {
    const { run } = await fixture(t, ({ url }) => (url.pathname === list ? pullList() : task(stale)));
    await assert.rejects(run({ timeoutMs: 200, check: () => new Promise(() => {}) }), AnalysisTimeoutError);
});

test("external abort stops injected sleep without another poll", { timeout: 5000 }, async (t) => {
    const { run, calls } = await fixture(t, ({ url }) => url.pathname === list ? pullList() : task(stale));
    const controller = new AbortController();
    const sleeping = Promise.withResolvers();
    const sleep = (_ms, { signal }) => {
        sleeping.resolve(signal);
        return new Promise(() => {});
    };
    const result = run({ sleep, signal: controller.signal });
    const sleepSignal = await sleeping.promise;
    controller.abort();
    await assert.rejects(result, { name: "AbortError" });
    assert.equal(sleepSignal.aborted, true);
    assert.deepEqual(calls.map(({ url }) => url.pathname), [list, ce]);
});

test("only OK, WARN and ERROR settle a Sonar gate", () => {
    assert.deepEqual(["OK", "WARN", "ERROR", "NONE", "IN_PROGRESS", undefined].map((status) => isSettledGate({ status })),
        [true, true, true, false, false, false]);
    assert.equal(isSettledGate(undefined), false);
});

test("a settled gate is returned at once, without another read or sleep", async () => {
    let reads = 0;
    const gate = await settledGate({
        read: async () => {
            reads += 1;
            return { status: "WARN" };
        },
        sleep: () => assert.fail("a settled gate must not wait"),
        signal: new AbortController().signal,
    });
    assert.deepEqual([gate, reads], [{ status: "WARN" }, 1]);
});

test("the gate is read again every interval until Sonar computes it", async () => {
    const { clock, sleep, delays } = fakeTime();
    const gates = [{ status: "NONE" }, { status: "IN_PROGRESS" }, { status: "ERROR", conditions: [] }];
    const gate = await settledGate({ read: async () => gates.shift(), sleep, clock, signal: new AbortController().signal });
    assert.deepEqual(gate, { status: "ERROR", conditions: [] });
    assert.deepEqual(delays, [15_000, 15_000]);
});

test("the gate wait stops at its limit with an injected clock and returns the last gate it read", async () => {
    const { clock, sleep, delays } = fakeTime();
    let reads = 0;
    const read = async () => {
        reads += 1;
        return { status: "NONE" };
    };
    assert.deepEqual(await settledGate({ read, sleep, clock, signal: new AbortController().signal }), { status: "NONE" });
    assert.equal(reads, 21);
    assert.deepEqual(delays, Array(20).fill(15_000));
});

test("the last wait before the limit is cut short", async () => {
    const { clock, sleep, delays } = fakeTime();
    let reads = 0;
    const read = async () => {
        reads += 1;
        return { status: "NONE" };
    };
    await settledGate({ read, sleep, clock, timeoutMs: 20_000, signal: new AbortController().signal });
    assert.deepEqual([reads, delays], [3, [15_000, 5_000]]);
});

test("a failed read ends the gate wait with its error, without another read", async () => {
    const { clock, sleep, delays } = fakeTime();
    let reads = 0;
    const read = async () => {
        reads += 1;
        throw new Error("Sonar project_status: HTTP 403");
    };
    await assert.rejects(settledGate({ read, sleep, clock, signal: new AbortController().signal }), { message: "Sonar project_status: HTTP 403" });
    assert.deepEqual([reads, delays], [1, []]);
});

test("an abort during the gate wait stops at once with the abort reason, even if the sleep ignores the signal", async () => {
    const controller = new AbortController();
    const reason = new Error("Run held");
    const sleeping = Promise.withResolvers();
    let reads = 0;
    const result = settledGate({
        read: async () => {
            reads += 1;
            return { status: "NONE" };
        },
        sleep: () => {
            sleeping.resolve();
            return new Promise(() => {});
        },
        signal: controller.signal,
    });
    await sleeping.promise;
    controller.abort(reason);
    await assert.rejects(result, (error) => error === reason);
    assert.equal(reads, 1);
});

test("an abort during the default gate sleep stops at once with the abort reason", async () => {
    const controller = new AbortController();
    const reason = new Error("Run held");
    let reads = 0;
    const read = async () => {
        reads += 1;
        setImmediate(() => controller.abort(reason));
        return { status: "NONE" };
    };
    await assert.rejects(settledGate({ read, signal: controller.signal }), (error) => error === reason);
    assert.equal(reads, 1);
});

test("an abort during an in-flight gate read stops at once with the abort reason", async () => {
    const controller = new AbortController();
    const reason = new Error("Run stopped");
    const reading = Promise.withResolvers();
    const result = settledGate({
        read: () => {
            reading.resolve();
            return new Promise(() => {});
        },
        signal: controller.signal,
    });
    await reading.promise;
    controller.abort(reason);
    await assert.rejects(result, (error) => error === reason);
});

test("an already aborted signal stops the gate wait before the first read", async () => {
    const controller = new AbortController();
    controller.abort("superseded");
    let reads = 0;
    const read = async () => {
        reads += 1;
    };
    await assert.rejects(settledGate({ read, signal: controller.signal }), (error) => error === "superseded");
    assert.equal(reads, 0);
});

test("invalid gate polling limits are refused before the first read", async () => {
    let reads = 0;
    const read = async () => {
        reads += 1;
        return { status: "NONE" };
    };
    await assert.rejects(settledGate({ read, timeoutMs: Number.NaN }), RangeError);
    await assert.rejects(settledGate({ read, intervalMs: -1 }), RangeError);
    assert.equal(reads, 0);
});

test("a gate wait without a signal polls the same way, with the real clock", async () => {
    const delays = [];
    const gates = [{ status: "NONE" }, { status: "OK" }];
    const sleep = async (ms) => {
        delays.push(ms);
    };
    assert.deepEqual(await settledGate({ read: async () => gates.shift(), sleep }), { status: "OK" });
    assert.deepEqual(delays, [15_000]);
});
