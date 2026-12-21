import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runContext } from "../lib/run-context.js";
import { createRunLog, harnessSha, RUN_EVENTS } from "../lib/run-log.js";

test("writes one durable JSON line per event, redacts details, and warns without awaiting a mirror", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-log-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "state", "run-log.jsonl");
    const secret = "fixture-value";
    const mirrored = [];
    const log = createRunLog({
        file, sha: "test-sha", pid: 123, secrets: [secret],
        mirror(entry) {
            mirrored.push(entry);
            if (entry.event === "claim") throw new Error(secret);
            return Promise.reject(new Error(secret));
        },
    });
    log.info("claim", { card: 42, details: { headers: { authorization: secret }, message: `value ${secret}`, nested: [{ token: secret, ok: 1 }] } });
    log.error("step_failed", { card: 42, step: "01-one", details: { error: `bad Authorization: Bearer ${secret}` } });
    log.write({ event: "model_call", tokens: { in: 12, out: 3, unknown: 99 }, model: "test-model" });
    assert.throws(() => log.info("unknown"), /Unknown run event/u);
    assert.throws(() => log.write({ event: "idle", level: "other" }), /Unknown run log level/u);
    assert.ok(RUN_EVENTS.includes("shutdown"));
    const read = () => readFileSync(file, "utf8");
    assert.equal(read().trim().split("\n").length, 3);
    await flush();
    const text = read();
    assert.ok(!text.includes(secret));
    const entries = text.trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(entries.map(({ level, event }) => [level, event]), [
        ["info", "claim"], ["error", "step_failed"], ["info", "model_call"], ["warn", "claim"], ["warn", "step_failed"],
    ]);
    for (const entry of entries) {
        assert.ok(Number.isFinite(Date.parse(entry.ts)));
        assert.equal(entry.pid, 123);
        assert.equal(entry.sha, "test-sha");
    }
    assert.deepEqual(entries[0].details, { message: "value [redacted]", nested: [{ ok: 1 }] });
    assert.deepEqual(entries[2].tokens, { in: 12, out: 3 });
    assert.ok(!Object.hasOwn(entries[2], "card"));
    assert.deepEqual(mirrored, entries.slice(0, 2));
    assert.deepEqual(entries[3].details, { reason: "mirror_failed" });
});

test("resolves checkout SHA and safely falls back outside a repository", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-sha-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.match(await harnessSha(fileURLToPath(new URL("../..", import.meta.url))), /^[0-9a-f]{40,64}$/u);
    assert.equal(await harnessSha(dir), "unknown");
    assert.throws(() => runContext(), /No active harness run/u);
});
