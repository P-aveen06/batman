import { createHash } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { readBootId } from "./boot-id.js";

function readText(file) {
    try {
        return readFileSync(file, "utf8");
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return null;
    }
}

function readJson(file) {
    const text = readText(file);
    return text === null ? null : JSON.parse(text);
}

// The alive time is only a better guess of when a run ended, so a file that cannot be read counts as missing.
function readTime(file) {
    try {
        const { at } = readJson(file) ?? {};
        return typeof at === "string" && !Number.isNaN(Date.parse(at)) ? at : undefined;
    } catch {
        return undefined;
    }
}

function atomicJson(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    const text = `${JSON.stringify(value)}\n`;
    const fd = openSync(tmp, "w", 0o600);
    try {
        try {
            writeFileSync(fd, text);
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(tmp, file);
    } catch (error) {
        rmSync(tmp, { force: true });
        throw error;
    }
}

// The lock holds { pid, boot }. The old format is a bare pid, which has no boot to compare.
function parseLock(text) {
    try {
        const value = JSON.parse(text);
        if (value !== null && typeof value === "object") return { pid: Number(value.pid), boot: value.boot ?? null };
    } catch {
        // Not JSON: the old format.
    }
    return { pid: Number(text), boot: null };
}

function isAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if (error.code === "EPERM") return true;
        if (error.code === "ESRCH") return false;
        throw error;
    }
}

// A lock from another boot is stale whatever its pid. Otherwise, or without a boot id on either side, the pid decides.
function holderAlive(text, boot) {
    const owner = parseLock(text);
    if (owner.boot && boot && owner.boot !== boot) return false;
    return isAlive(owner.pid);
}

export function fileId(value) {
    const id = String(value);
    if (!/^[\w.-]+$/u.test(id)) throw new Error("Invalid state file identifier");
    return id;
}

export function stepsFingerprint(stepNames) {
    return createHash("sha256").update(stepNames.join("\n")).digest("hex");
}

export function createState(dataDir, { bootId = readBootId() } = {}) {
    const root = join(dataDir, "state");
    const current = join(root, "current.json");
    const lock = join(root, "harness.pid");
    const wait = join(root, "wait.json");
    const alive = join(root, "alive.json");
    const lockText = `${JSON.stringify({ pid: process.pid, boot: bootId })}\n`;
    const journalPath = (card) => join(root, "journal", `card-${fileId(card)}.jsonl`);
    const manifestPath = (card, threadId) => join(root, "attempts", `card-${fileId(card)}-${fileId(threadId)}.json`);
    let locked = false;

    function acquireLock() {
        mkdirSync(root, { recursive: true });
        for (;;) {
            try {
                writeFileSync(lock, lockText, { flag: "wx", mode: 0o600 });
                locked = true;
                return;
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
                const owner = readText(lock);
                if (owner === "" || (owner !== null && holderAlive(owner, bootId))) throw new Error("Harness lock is already held");
                if (owner !== null && readText(lock) === owner) rmSync(lock, { force: true });
            }
        }
    }

    function releaseLock() {
        if (!locked) return;
        if (readText(lock) === lockText) rmSync(lock, { force: true });
        locked = false;
    }

    return {
        journalFor(card) {
            const file = journalPath(card);
            mkdirSync(dirname(file), { recursive: true });
            return new FileOmegaDurableTaskJournalStore(file);
        },
        readCurrent: () => readJson(current),
        writeCurrent: (value) => atomicJson(current, value),
        clearCurrent: () => rmSync(current, { force: true }),
        readWait: () => readJson(wait),
        writeWait: (value) => atomicJson(wait, value),
        clearWait: () => rmSync(wait, { force: true }),
        readAlive: () => readTime(alive),
        writeAlive: (at) => atomicJson(alive, { at }),
        acquireLock,
        releaseLock,
        readManifest: (card, threadId) => readJson(manifestPath(card, threadId)),
        writeManifest: (card, threadId, value) => atomicJson(manifestPath(card, threadId), value),
        workspaceFor(card) {
            const path = join(dataDir, "workspaces", `card-${fileId(card)}`);
            mkdirSync(path, { mode: 0o2770, recursive: true });
            chmodSync(path, 0o2770);
            return path;
        },
    };
}
