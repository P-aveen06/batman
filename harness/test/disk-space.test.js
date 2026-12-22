import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDiskGuard, freeBytes, MIN_FREE_BYTES } from "../lib/disk-space.js";

const GiB = 1024 ** 3;

function recordingLog() {
    const entries = [];
    const write = (level) => (event, fields) => { entries.push({ level, event, ...fields }); };
    return { entries, log: { error: write("error"), warn: write("warn"), info: write("info") } };
}

test("the disk limit is 2 GiB, and freeBytes reports the space the user can write", async () => {
    assert.equal(MIN_FREE_BYTES, 2 * GiB);
    const bytes = await freeBytes(tmpdir());
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0, "free bytes must be a positive whole number");
    await assert.rejects(freeBytes(join(tmpdir(), "nightshift-missing-dir-for-statfs")), { code: "ENOENT" });
});

test("a shortage is logged once when it starts, passed on, and logged as recovered when space returns", async () => {
    const { entries, log } = recordingLog();
    const changes = [];
    let free = 3 * GiB;
    const measured = [];
    const guard = createDiskGuard({
        dir: "/data", log, measure: async (dir) => { measured.push(dir); return free; }, onChange: (low) => changes.push(low),
    });

    assert.equal(await guard.isLow(), false);
    free = GiB;
    assert.equal(await guard.isLow(), true);
    free = GiB + GiB / 2;
    assert.equal(await guard.isLow(), true);
    assert.deepEqual(entries, [{ level: "error", event: "disk_low", details: { free_bytes: GiB } }]);
    assert.deepEqual(changes, [true]);

    free = 2 * GiB;
    assert.equal(await guard.isLow(), false);
    assert.deepEqual(entries.at(-1), { level: "info", event: "disk_ok", details: { free_bytes: 2 * GiB } });
    assert.deepEqual(changes, [true, false]);
    assert.deepEqual([...new Set(measured)], ["/data"]);
});

test("a failing measurement is logged once and never blocks a claim", async () => {
    const { entries, log } = recordingLog();
    const changes = [];
    let fail = true;
    let free = GiB;
    async function measure() {
        if (fail) throw new Error("statfs denied");
        return free;
    }
    const guard = createDiskGuard({ dir: "/data", log, measure, onChange: (low) => changes.push(low) });

    assert.equal(await guard.isLow(), false);
    assert.equal(await guard.isLow(), false);
    assert.deepEqual(entries, [{ level: "warn", event: "recovery", details: { reason: "disk_check_failed" } }]);

    fail = false;
    assert.equal(await guard.isLow(), true);
    fail = true;
    assert.equal(await guard.isLow(), false, "a failed sample does not block a claim");
    assert.equal(entries.filter(({ event }) => event === "recovery").length, 1);
    assert.deepEqual(changes, [true], "a failed sample is not a change of disk state");
});
