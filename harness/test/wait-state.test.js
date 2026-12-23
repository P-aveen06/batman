import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelProviderHttpError } from "@future-agi/omega-core";
import { BoardError } from "../lib/board-client.js";
import { OUTAGE_CAP, createWaits, planWait, waitBody } from "../lib/wait-state.js";
import { TirionFailedError } from "../lib/tirion.js";

const START = Date.parse("2026-12-22T10:00:00.000Z");
const MINUTE = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const opencodeLimit = () => new ModelProviderHttpError("Model provider opencode failed: 402 payment required", 402);
const tirionLimit = () => new TirionFailedError("Tirion did not complete successfully (incomplete)", { failureKind: "limit", waitCode: "usage_limit" });
const serviceDown = () => new BoardError(503, "Server error", "transient");
const network = () => new BoardError(undefined, "Board request failed", "transient");
const noUsage = async () => {
    throw new Error("the usage address must not be asked here");
};
const usageSays = (answer) => async () => answer;
const saved = (code, count, card = 7) => ({ code, source: "opencode", since: iso(START), resumeAt: iso(START), count, card, active: false });
const minutesOf = (wait) => (Date.parse(wait.resumeAt) - START) / MINUTE;

const plan = (error, previous, options = {}) => planWait({
    error, previous, card: 7, now: START, healthy: true, usage: noUsage, ...options,
});

// Plans a streak of waits, each one after the last, and gives the minutes each one lasts.
async function streakMinutes(error, count) {
    const minutes = [];
    let previous = null;
    for (let index = 0; index < count; index++) {
        previous = await plan(error(), previous, { usage: usageSays({ limited: false }) });
        minutes.push(minutesOf(previous));
    }
    return minutes;
}

test("a usage limit from OpenCode waits until its usage address resets, and the first wait of a streak is number 1", async () => {
    const wait = await plan(opencodeLimit(), null, { usage: usageSays({ limited: true, resumeAt: START + 120 * MINUTE }) });
    assert.deepEqual(wait, {
        code: "usage_limit", source: "opencode", since: iso(START), resumeAt: iso(START + 120 * MINUTE), count: 1, card: 7, active: true,
    });
});

test("without a usable usage answer, limits wait 15, 30 and then 60 minutes, and Tirion's limit is never asked about", async () => {
    assert.deepEqual(await streakMinutes(opencodeLimit, 4), [15, 30, 60, 60]);
    const tirion = await plan(tirionLimit(), null);
    assert.deepEqual([tirion.source, tirion.code, minutesOf(tirion)], ["chatgpt", "usage_limit", 15]);
});

test("a refused rate limit that asks for a longer pause is waited in full", async () => {
    const asked = new ModelProviderHttpError("Model provider opencode failed: 429 rate limit", 429, 120 * MINUTE);
    const wait = await plan(asked, null, { usage: usageSays({ limited: false }) });
    assert.equal(minutesOf(wait), 120);
});

test("outages wait 1, 2, 5, 10 and then 15 minutes, and a server error is a service_down wait", async () => {
    assert.deepEqual(await streakMinutes(serviceDown, 5), [1, 2, 5, 10, 15]);
    assert.equal((await plan(serviceDown(), null)).code, "service_down");
});

test("a network failure is a network wait, and a Tirion outage keeps its own source and code", async () => {
    assert.equal((await plan(network(), null)).code, "network");
    const outage = new TirionFailedError("stopped", { failureKind: "outage", waitCode: "service_down" });
    const wait = await plan(outage, null);
    assert.deepEqual([wait.source, wait.code, minutesOf(wait)], ["chatgpt", "service_down", 1]);
});

test("a streak counts only its own kind of wait: a limit after outages starts at 15 minutes, and an outage after a limit at 1", async () => {
    const afterOutages = await plan(opencodeLimit(), saved("service_down", 3), { usage: usageSays({ limited: false }) });
    assert.deepEqual([afterOutages.count, minutesOf(afterOutages)], [1, 15]);
    const afterLimits = await plan(serviceDown(), saved("usage_limit", 2));
    assert.deepEqual([afterLimits.count, minutesOf(afterLimits)], [1, 1]);
});

test("five outage waits of one card fail the sixth failure while every service answers, but not otherwise", async () => {
    const streak = saved("service_down", OUTAGE_CAP, 7);
    assert.equal(await plan(serviceDown(), streak), null);
    assert.notEqual(await plan(serviceDown(), streak, { healthy: false }), null, "a failing service is not the card's fault");
    assert.notEqual(await plan(serviceDown(), saved("service_down", OUTAGE_CAP, 8)), null, "another card has its own count");
    assert.notEqual(await plan(opencodeLimit(), streak, { usage: usageSays({ limited: false }) }), null, "limits have no cap");
});

test("the wait body tells the board the code and the resume time only", () => {
    assert.deepEqual(waitBody({ code: "network", resumeAt: iso(START), count: 2, card: 7 }), { code: "network", resume_at: iso(START) });
});

// The gate: fake state, board, status and log, with the clock moved by hand.
function harness(initial = null) {
    let stored = initial;
    let now = START;
    const reports = [];
    const entries = [];
    const lost = [];
    const asked = [];
    const state = {
        readWait: () => stored,
        writeWait: (value) => { stored = structuredClone(value); },
        clearWait: () => { stored = null; },
    };
    const status = { report: async (body) => { reports.push(body); return true; } };
    const log = {
        info: (event, fields) => entries.push({ level: "info", event, ...fields }),
        warn: (event, fields) => entries.push({ level: "warn", event, ...fields }),
    };
    const board = { lostContact: () => lost.shift() ?? null };
    const clock = { now: () => now };
    const make = (usage = usageSays({ limited: false })) => createWaits({
        state, board, status, log, clock, usage: async () => { asked.push(now); return usage(); }, healthy: () => true,
    });
    return {
        state, reports, entries, lost, asked, make,
        at: (ms) => { now = START + ms; },
    };
}

test("begin saves the wait, logs it as started, and tells the board it is waiting", async () => {
    const h = harness();
    const waits = h.make();
    const wait = await waits.plan(opencodeLimit(), 7);
    await waits.begin(wait, { card: 7, job: "build" }, "Model provider opencode failed: 402");
    assert.deepEqual(h.state.readWait(), wait);
    assert.deepEqual(h.reports, [{ state: "waiting", code: "usage_limit", resume_at: wait.resumeAt, since: wait.since }]);
    assert.deepEqual(h.entries.find(({ event }) => event === "wait_started"), {
        level: "warn", event: "wait_started", card: 7, job: "build",
        details: { code: "usage_limit", source: "opencode", resume_at: wait.resumeAt, count: 1, message: "Model provider opencode failed: 402" },
    });
});

test("while a wait holds nothing is claimed, the waiting status comes each minute, and the end reports running", async () => {
    const h = harness();
    const waits = h.make();
    h.state.writeWait({ code: "network", source: "opencode", since: iso(START), resumeAt: iso(START + 3 * MINUTE), count: 1, card: 7, active: true });
    await waits.announce(undefined);
    h.at(30_000);
    assert.equal(await waits.holds(), true);
    assert.equal(h.reports.length, 1, "no repeat before a minute");
    h.at(60_000);
    assert.equal(await waits.holds(), true);
    assert.equal(h.reports.length, 2);
    h.at(3 * MINUTE);
    assert.equal(await waits.holds(), false);
    assert.equal(h.state.readWait().active, false);
    assert.deepEqual(h.reports.at(-1), { state: "running" });
    assert.deepEqual(h.entries.find(({ event }) => event === "wait_ended").details, { code: "network", waited_ms: 3 * MINUTE, reason: "time" });
});

test("an OpenCode limit ends early when the usage address shows no limit, and that is asked at most once an hour", async () => {
    const h = harness();
    const answers = [{ limited: true, resumeAt: START + 10 * 60 * MINUTE }, { limited: true }, { limited: false }];
    const waits = h.make(async () => answers.shift());
    const wait = await waits.plan(opencodeLimit(), 7);
    await waits.begin(wait, { card: 7 }, "limit");
    h.at(30 * MINUTE);
    assert.equal(await waits.holds(), true);
    assert.deepEqual(h.asked, [START], "only the check at the start so far: the hour has not passed");
    h.at(60 * MINUTE);
    assert.equal(await waits.holds(), true, "still limited at the first recheck");
    h.at(120 * MINUTE);
    assert.equal(await waits.holds(), false);
    assert.deepEqual(h.asked, [START, START + 60 * MINUTE, START + 120 * MINUTE]);
    assert.equal(h.entries.find(({ event }) => event === "wait_ended").details.reason, "limit_reset");
});

test("a wait for OpenCode ends when the agents were moved to OpenAI, and the other way round", async (t) => {
    const previous = process.env.MODEL_PROVIDER;
    t.after(() => {
        if (previous === undefined) delete process.env.MODEL_PROVIDER;
        else process.env.MODEL_PROVIDER = previous;
    });
    for (const [source, provider] of [["opencode", "openai"], ["openai", "opencode"]]) {
        const h = harness({ ...saved("usage_limit", 1), source, resumeAt: iso(START + 7 * 24 * 60 * MINUTE), active: true });
        const waits = h.make(usageSays({ limited: true }));
        process.env.MODEL_PROVIDER = source;
        assert.equal(await waits.holds(), true);
        process.env.MODEL_PROVIDER = provider;
        assert.equal(await waits.holds(), false);
        assert.equal(h.entries.find(({ event }) => event === "wait_ended").details.reason, "provider_changed");
        h.state.writeWait({ ...saved("service_down", OUTAGE_CAP), source });
        assert.equal((await waits.plan(serviceDown(), 7)).count, 1, "the old service's streak does not count for the new one");
    }
});

test("a restart keeps the saved wait as it is, and announces it as waiting", async () => {
    const h = harness();
    const wait = { code: "usage_limit", source: "opencode", since: iso(START), resumeAt: iso(START + 15 * MINUTE), count: 1, card: 7, active: true };
    h.state.writeWait(wait);
    h.at(5 * MINUTE);
    await h.make().announce(iso(START - MINUTE));
    assert.deepEqual(h.reports, [{ state: "waiting", code: "usage_limit", resume_at: wait.resumeAt, since: wait.since }]);
    assert.deepEqual(h.state.readWait(), wait);
});

test("announce with no saved wait says running, with the time it is given", async () => {
    const h = harness();
    await h.make().announce(iso(START - MINUTE));
    assert.deepEqual(h.reports, [{ state: "running", since: iso(START - MINUTE) }]);
});

test("settle ends the streak, so the next failure starts at the first wait", async () => {
    const h = harness(saved("service_down", 3));
    const waits = h.make();
    waits.settle();
    assert.equal(h.state.readWait(), null);
    assert.equal((await waits.plan(serviceDown(), 7)).count, 1);
});

test("a lost contact is reported as a network wait from the last answer, then the state is shown again", async () => {
    const h = harness();
    const waits = h.make();
    h.lost.push({ since: iso(START - 5 * MINUTE) });
    await waits.refresh();
    assert.deepEqual(h.reports, [
        { state: "waiting", code: "network", since: iso(START - 5 * MINUTE) },
        { state: "running" },
    ]);
    await waits.refresh();
    assert.equal(h.reports.length, 2, "a contact that was not lost reports nothing");
});

test("a lost contact during a wait shows the wait again after the network note", async () => {
    const h = harness();
    const waits = h.make();
    const wait = await waits.plan(opencodeLimit(), 7);
    await waits.begin(wait, { card: 7 }, "limit");
    h.lost.push({ since: iso(START) });
    await waits.refresh();
    assert.deepEqual(h.reports.slice(-2), [
        { state: "waiting", code: "network", since: iso(START) },
        { state: "waiting", code: "usage_limit", resume_at: wait.resumeAt, since: wait.since },
    ]);
});
