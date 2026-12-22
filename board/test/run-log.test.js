import { describe, expect, test } from "vitest";
import { buildRunLog } from "../src/worker/run-log.js";
import { deriveHarness } from "../src/worker/db-status.js";

const T = (minute, second = 0) => `2026-12-19T12:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;
const now = T(30);
const work = (task_id, start, end, extra = {}) => ({
    kind: "work", task_id, project_id: "todo-app", attempt: 1, started_at: T(...start), ended_at: end ? T(...end) : null,
    outcome: "queued", epoch_id: `e-${task_id}-${start.join("")}`, ...extra,
});
const pause = (code, start, end = null) => ({ kind: "pause", code, started_at: T(...start), ended_at: end ? T(...end) : null });
const titles = new Map([["t1", { title: "Card one", project_id: "todo-app", module_title: null, merged_at: null, attempt: 1, column: "build" }]]);
const base = { now, leaseMinutes: 5, leases: [], tasks: titles, projects: [{ id: "todo-app", name: "Todo app", state: "running", state_changed_at: null }], sessions: [] };
const run = (overrides) => buildRunLog({ ...base, spans: [], ...overrides });

describe("run log maths", () => {
    test("played time is a work span minus the pause that overlaps it, and the pause is unplugged time", () => {
        const log = run({
            spans: [work("t1", [0, 0], [10, 0], { outcome: "merged" }), pause("usage_limit", [5, 0], [6, 0])],
            allPauses: [pause("usage_limit", [5, 0], [6, 0])],
        });
        expect(log.totals).toMatchObject({ played_ms: 9 * 60_000, unplugged_ms: 60_000, stops: 1, merged: 0 });
        expect(log.timeline.map(({ kind, played_ms }) => [kind, played_ms ?? null])).toEqual([
            ["work", 5 * 60_000], ["pause", null], ["work", 4 * 60_000],
        ]);
    });

    test("an open span runs to now while its lease is live, and to its last heartbeat once the lease expired", () => {
        const spans = [work("t1", [0, 0], null)];
        const live = run({ spans, leases: [{ epoch_id: spans[0].epoch_id, expires_at: T(8) }], now: T(3) });
        expect(live.totals.played_ms).toBe(3 * 60_000);
        expect(live.timeline[0]).toMatchObject({ ended_at: null, current: { task_id: "t1", title: "Card one" } });
        expect(live.tasks[0]).toMatchObject({ outcome: "building", ended_at: null });
        const expired = run({ spans, leases: [{ epoch_id: spans[0].epoch_id, expires_at: T(8) }], now: T(10) });
        expect(expired.totals.played_ms).toBe(3 * 60_000);
        expect(expired.tasks[0]).toMatchObject({ outcome: "queued", ended_at: T(3) });
    });

    test("from clips spans and pauses that began earlier", () => {
        const log = run({
            from: T(1), spans: [work("t1", [0, 0], [10, 0], { outcome: "merged" })],
            allPauses: [pause("network", [0, 0], [2, 0])],
        });
        expect(log.from).toBe(T(1));
        expect(log.totals).toMatchObject({ played_ms: 8 * 60_000, unplugged_ms: 60_000, stops: 1, merged: 0 });
        expect(log.started_at).toBe(T(1));
    });

    test("a pause that ends before from is dropped, and merged counts only tasks merged on or after from", () => {
        const merged = new Map([...titles, ["t2", { title: "Two", project_id: "todo-app", merged_at: T(5), attempt: 1, column: "in_pr" }]]);
        const log = run({
            from: T(4), tasks: merged, spans: [work("t1", [0, 0], [3, 0])],
            allPauses: [pause("usage_limit", [0, 0], [1, 0])],
        });
        expect(log.totals).toMatchObject({ played_ms: 0, unplugged_ms: 0, stops: 0, merged: 1 });
    });

    test("a merge after now is left out, so a log read as of an earlier time doesn't count it", () => {
        const merged = new Map([...titles, ["t2", { title: "Two", project_id: "todo-app", merged_at: T(5), attempt: 1, column: "in_pr" }]]);
        expect(run({ now: T(4), tasks: merged, spans: [work("t1", [0, 0], [3, 0])] }).totals.merged).toBe(0);
    });

    test("silence over three minutes is an open offline pause, not a stop; it stays out of played time", () => {
        const log = run({ spans: [work("t1", [0, 0], [2, 0], { outcome: "queued" })], lastSeenAt: T(2, 30), now: T(10) });
        expect(log.timeline.at(-1)).toMatchObject({ kind: "pause", code: "offline", started_at: T(2, 30), ended_at: null });
        expect(log.totals).toMatchObject({ played_ms: 2 * 60_000, unplugged_ms: 7 * 60_000 + 30_000, stops: 0 });
    });

    test("silence of exactly three minutes is not offline yet", () => {
        const log = run({ lastSeenAt: T(27), now: now });
        expect(log.totals.unplugged_ms).toBe(0);
    });

    test("consecutive pauses stay separate and never make an empty work entry", () => {
        const log = run({
            spans: [work("t1", [0, 0], [5, 0], { outcome: "queued" })],
            allPauses: [pause("network", [1, 0], [2, 0]), pause("network", [2, 0], [3, 0])],
        });
        expect(log.timeline.map(({ kind }) => kind)).toEqual(["work", "pause", "pause", "work"]);
        expect(log.timeline.filter(({ kind }) => kind === "work").every(({ played_ms }) => played_ms > 0)).toBe(true);
        expect(log.totals.stops).toBe(2);
    });

    test("during names the task whose span was cut by a waiting result, or open at the pause", () => {
        const cut = run({
            spans: [work("t1", [0, 0], [1, 0], { outcome: "waiting" })],
            allPauses: [pause("usage_limit", [1, 0], [4, 0])],
        });
        expect(cut.timeline.find(({ kind }) => kind === "pause").during).toEqual({ task_id: "t1", title: "Card one", project_id: "todo-app" });
        const open = run({
            spans: [work("t1", [0, 0], [5, 0], { outcome: "queued" })],
            allPauses: [pause("network", [2, 0], [3, 0])],
        });
        expect(open.timeline.find(({ kind }) => kind === "pause").during?.task_id).toBe("t1");
    });

    test("longest picks the stretch with most played time, and projects carry average and first try", () => {
        const tasks = new Map([
            ["t1", { title: "A", project_id: "todo-app", merged_at: T(4), attempt: 1, column: "in_pr" }],
            ["t2", { title: "B", project_id: "todo-app", merged_at: T(12), attempt: 2, column: "in_pr" }],
        ]);
        const log = run({
            tasks,
            spans: [work("t1", [0, 0], [4, 0], { outcome: "merged" }), work("t2", [6, 0], [12, 0], { outcome: "merged" })],
            allPauses: [pause("network", [4, 0], [6, 0])],
        });
        expect(log.totals.longest).toEqual({ ms: 6 * 60_000, started_at: T(6), ended_at: T(12) });
        expect(log.projects[0]).toMatchObject({ merged: 2, first_try: 1, average_ms: 5 * 60_000, building: false });
    });

    test("a stop in the middle of a card ends the stretch before it, also while the card goes on afterwards", () => {
        const spans = [work("t1", [0, 0], null)];
        const leases = [{ epoch_id: spans[0].epoch_id, expires_at: T(14) }];
        const resumed = run({ spans, leases, allPauses: [pause("offline", [8, 0], [9, 0])], now: T(12) });
        expect(resumed.timeline).toMatchObject([
            { kind: "work", started_at: T(0), ended_at: T(8), current: null },
            { kind: "pause", ended_at: T(9) },
            { kind: "work", started_at: T(9), ended_at: null, current: { task_id: "t1" } },
        ]);
        expect(resumed.totals.longest).toEqual({ ms: 8 * 60_000, started_at: T(0), ended_at: T(8) });
        expect(resumed.tasks[0]).toMatchObject({ outcome: "building", ended_at: null });

        const unplugged = run({ spans, leases, lastSeenAt: T(8), now: T(12) });
        expect(unplugged.totals.longest).toEqual({ ms: 8 * 60_000, started_at: T(0), ended_at: T(8) });
        expect(unplugged.timeline.map(({ kind, ended_at }) => [kind, ended_at])).toEqual([["work", T(8)], ["pause", null]]);
    });

    test("with no spans there is nothing to show", () => {
        const log = run({ tasks: new Map() });
        expect(log).toMatchObject({ started_at: null, timeline: [], tasks: [], totals: { played_ms: 0, unplugged_ms: 0, stops: 0, longest: null, merged: 0, needs_you: 0 } });
        expect(log.projects).toEqual([expect.objectContaining({ merged: 0, average_ms: null, played_ms: 0 })]);
    });
});

describe("harness status derivation", () => {
    const row = { last_seen_at: T(29), resume_at: T(45) };
    test("unknown before the first call, offline after three silent minutes", () => {
        expect(deriveHarness(null, null, false, now).state).toBe("unknown");
        expect(deriveHarness({ last_seen_at: T(20), resume_at: null }, null, false, now)).toMatchObject({ state: "offline", since: T(20) });
    });
    test("waiting with an open wait pause, working with a live lease, otherwise idle", () => {
        expect(deriveHarness(row, { code: "usage_limit", started_at: T(27) }, false, now))
            .toMatchObject({ state: "waiting", code: "usage_limit", resume_at: T(45), since: T(27) });
        expect(deriveHarness(row, null, true, now).state).toBe("working");
        expect(deriveHarness(row, null, false, now).state).toBe("idle");
    });
});
