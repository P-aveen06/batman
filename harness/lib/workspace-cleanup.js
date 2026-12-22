import { lstat, readdir, rm, unlink } from "node:fs/promises";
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

async function removeEntry({ path, link }) {
    if (link) return unlink(path);
    return rm(path, { recursive: true, force: true });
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
            await removeEntry(entry);
            removed++;
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length) throw errors[0];
    return removed;
}

export async function cleanWorkspace({ card, dataDir, reason, log, secrets }) {
    try {
        const removed = await removeDependencies(workspacePath(dataDir, card));
        if (removed) log.info("workspace_cleanup", { card, details: { removed, reason } });
    } catch (error) {
        log.warn("workspace_cleanup", { card, details: { reason, error: safeError(error, secrets) } });
    }
}

export async function sweepWorkspaces({ cards, dataDir, current, signal, log, secrets }) {
    for (const card of cards) {
        if (signal?.aborted) return;
        if (finished(card) && !sameCard(card.id, current)) {
            await cleanWorkspace({ card: card.id, dataDir, reason: "startup_sweep", log, secrets });
        }
    }
}
