import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lastLogTime, runLogFile } from "../lib/run-log.js";

const line = (ts) => JSON.stringify({ ts, level: "info", event: "idle" });
const A = "2026-12-22T10:00:01.000Z";
const B = "2026-12-22T10:00:02.000Z";
const C = "2026-12-22T10:00:03.000Z";

function logWith(t, text) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-tail-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "run-log.jsonl");
    writeFileSync(file, text);
    return file;
}

test("a log that does not exist has no last time", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-tail-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.equal(lastLogTime(join(dir, "missing.jsonl")), undefined);
});

test("the last complete line gives the time", (t) => {
    assert.equal(lastLogTime(logWith(t, `${line(A)}\n${line(B)}\n`)), B);
});

test("a last line cut off before its newline is not read", (t) => {
    assert.equal(lastLogTime(logWith(t, `${line(A)}\n${line(B)}\n{"ts":"${C}","ev`)), B);
});

test("lines without a time, and lines that are not JSON, are skipped", (t) => {
    assert.equal(lastLogTime(logWith(t, `${line(A)}\n{"event":"idle"}\nnot json\n`)), A);
    assert.equal(lastLogTime(logWith(t, `${line(A)}\nnull\n`)), A);
});

test("a line cut at the start of the last 64 KB is not read, and the complete line after it is", (t) => {
    const long = JSON.stringify({ ts: "2026-12-22T09:00:00.000Z", note: "x".repeat(70 * 1024) });
    assert.equal(lastLogTime(logWith(t, `${long}\n${line(C)}\n`)), C);
});

test("when the window holds no complete line, there is no last time", (t) => {
    const long = JSON.stringify({ ts: "2026-12-22T09:00:00.000Z", note: "x".repeat(70 * 1024) });
    assert.equal(lastLogTime(logWith(t, `${long}\n`)), undefined);
    assert.equal(lastLogTime(logWith(t, "")), undefined);
});

test("the run log is in the state folder of the data folder", () => {
    assert.equal(runLogFile("/data"), join("/data", "state", "run-log.jsonl"));
});
