import { createHash } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";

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

function isAlive(text) {
    const pid = Number(text);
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

function fileId(value) {
    const id = String(value);
    if (!/^[\w.-]+$/u.test(id)) throw new Error("Invalid state file identifier");
    return id;
}

export function stepsFingerprint(stepNames) {
    return createHash("sha256").update(stepNames.join("\n")).digest("hex");
}

export function createState(dataDir) {
    const root = join(dataDir, "state");
    const current = join(root, "current.json");
    const lock = join(root, "harness.pid");
    const pid = `${process.pid}\n`;
    const journalPath = (card) => join(root, "journal", `card-${fileId(card)}.jsonl`);
    const manifestPath = (card, threadId) => join(root, "attempts", `card-${fileId(card)}-${fileId(threadId)}.json`);
    let locked = false;

    function acquireLock() {
        mkdirSync(root, { recursive: true });
        for (;;) {
            try {
                writeFileSync(lock, pid, { flag: "wx", mode: 0o600 });
                locked = true;
                return;
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
                const owner = readText(lock);
                if (owner === "" || isAlive(owner)) throw new Error("Harness lock is already held");
                if (owner !== null && readText(lock) === owner) rmSync(lock, { force: true });
            }
        }
    }

    function releaseLock() {
        if (!locked) return;
        if (readText(lock) === pid) rmSync(lock, { force: true });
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
