import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createState } from "./state.js";

function segment(value) {
    const text = String(value);
    if (!/^[\w-][\w.-]*$/u.test(text)) throw new Error("Invalid artifact identifier");
    return text;
}

function atomicWrite(file, value) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    const fd = openSync(tmp, "wx", 0o600);
    try {
        try {
            writeFileSync(fd, `${JSON.stringify(value)}\n`);
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(tmp, file);
    } finally {
        rmSync(tmp, { force: true });
    }
}

export function createArtifacts(dataDir, state = createState(dataDir)) {
    const path = (cardId, threadId, name) => join(dataDir, "state", "artifacts", `card-${segment(cardId)}`,
        segment(threadId), `${segment(name)}.json`);
    return {
        read(cardId, threadId, name) {
            try {
                return JSON.parse(readFileSync(path(cardId, threadId, name), "utf8"));
            } catch (error) {
                if (error.code === "ENOENT") return null;
                throw error;
            }
        },
        write(cardId, threadId, name, value) {
            atomicWrite(path(cardId, threadId, name), value);
        },
        latestThread(cardId, job, attempt) {
            const base = `${segment(job)}-${segment(attempt)}`;
            if (!state.readManifest(cardId, base)) return null;
            let latest = base;
            for (let index = 1; state.readManifest(cardId, `${base}.r${index}`); index++) {
                latest = `${base}.r${index}`;
            }
            return latest;
        },
    };
}
