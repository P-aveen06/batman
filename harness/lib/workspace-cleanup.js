import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { safeError } from "./config.js";

const COLUMNS = ["todo", "build", "validation", "in_pr", "on_hold"];
const SAFE_ID = /^[\w.-]+$/u;
const sameCard = (a, b) => b !== undefined && String(a) === String(b);
const finished = (card) => card.run_status === "needs_you" || (card.column === "in_pr" && card.run_status === "done");

export function cardStopped({ job, outcome, to, held }) {
    if (!COLUMNS.includes(to)) return false;
    if (outcome === "failed") return to !== "on_hold";
    if (outcome === "red") return to === "on_hold" && !held;
    return job === "ship" && outcome === "done" && to === "in_pr";
}

function workspacePath(dataDir, card) {
    const id = String(card);
    // The same identifier rule as state.js, checked before the path is built.
    if (!SAFE_ID.test(id)) throw new Error("Invalid card identifier");
    return join(dataDir, "workspaces", `card-${id}`);
}

async function isDirectory(path) {
    try {
        return (await lstat(path)).isDirectory();
    } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
    }
}

function skipped(dir, root, name) {
    return name === ".git" || (dir === root && name === ".nightshift");
}

async function findNodeModules(dir, root, found, errors) {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
        errors.push(error);
        return [];
    });
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.name === "node_modules" && (entry.isDirectory() || entry.isSymbolicLink())) {
            found.push({ path, link: entry.isSymbolicLink() });
        } else if (entry.isDirectory() && !skipped(dir, root, entry.name)) {
            await findNodeModules(path, root, found, errors);
        }
    }
}

async function moveAside(workspace, path) {
    const dir = join(workspace, ".nightshift");
    await mkdir(dir, { recursive: true, mode: 0o2770 });
    // Never move a symlink, and never move into one: both ends must be plain folders.
    if (!(await lstat(dir)).isDirectory() || !(await lstat(path)).isDirectory()) throw new Error(`not a plain folder: ${path}`);
    await rename(path, join(dir, `node_modules-${randomUUID()}`));
}

async function removeEntry(workspace, { path, link }) {
    if (link) return unlink(path);
    try {
        await rm(path, { recursive: true, force: true });
    } catch (error) {
        if (!["EACCES", "EPERM"].includes(error.code)) throw error;
        // Vitest can leave node_modules/.vitest unreadable to the harness user. Move what is left out of the way.
        try {
            await moveAside(workspace, path);
        } catch {
            throw error;
        }
    }
}

export async function removeDependencies(workspace) {
    if (!await isDirectory(workspace)) return 0;
    // Remove the install stamp first, so a half-finished delete cannot look like a cached install.
    await rm(join(workspace, ".nightshift", "install.sha"), { force: true });
    const found = [];
    const errors = [];
    await findNodeModules(workspace, workspace, found, errors);
    let removed = 0;
    for (const entry of found) {
        try {
            await removeEntry(workspace, entry);
            removed++;
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length) throw errors[0];
    return removed;
}

export async function cleanWorkspace({ card, project, dataDir, reason, log, secrets }) {
    // A sweep passes no project, and its lines carry no project field.
    const fields = project === undefined ? { card } : { card, project };
    try {
        const removed = await removeDependencies(workspacePath(dataDir, card));
        if (removed) log.info("workspace_cleanup", { ...fields, details: { removed, reason } });
    } catch (error) {
        log.warn("workspace_cleanup", { ...fields, details: { reason, error: safeError(error, secrets) } });
    }
}

export async function sweepWorkspaces({ cards, dataDir, current, signal, log, secrets, reason = "startup_sweep" }) {
    for (const card of cards) {
        if (signal?.aborted) return;
        if (finished(card) && !sameCard(card.id, current)) {
            await cleanWorkspace({ card: card.id, dataDir, reason, log, secrets });
        }
    }
}
