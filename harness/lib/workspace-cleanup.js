import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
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

// fs.rm rejects at its first unreadable folder while the rest is still being deleted, so moving the folder then strands
// that rest. This deletes everything it can and returns the first error, if any.
async function removeTree(dir) {
    let refused;
    const keep = (error) => { if (error.code !== "ENOENT") refused ??= error; };
    const entries = await readdir(dir, { withFileTypes: true }).catch((error) => { keep(error); return []; });
    for (const entry of entries) {
        const path = join(dir, entry.name);
        // Not `refused ??= await …`, which would skip the rest after the first refusal.
        const error = entry.isDirectory() ? await removeTree(path) : await unlink(path).catch((reason) => reason);
        if (error) keep(error);
    }
    if (!refused) await rmdir(dir).catch(keep);
    return refused;
}

// Out of the workspace: lint, tests and Sonar scan everything in it that is not called node_modules.
async function moveAside(workspace, path) {
    const dir = join(dirname(workspace), ".leftovers");
    await mkdir(dir, { recursive: true, mode: 0o2770 });
    // Never move a symlink, and never move into one: both ends must be plain folders.
    if (!(await lstat(dir)).isDirectory() || !(await lstat(path)).isDirectory()) throw new Error(`not a plain folder: ${path}`);
    await rename(path, join(dir, `${basename(workspace)}-${randomUUID()}`));
}

// Deletes a folder and returns whether an unreadable part had to be moved aside.
async function removeFolder(workspace, path) {
    const refused = await removeTree(path);
    if (!refused) return false;
    if (!["EACCES", "EPERM"].includes(refused.code)) throw refused;
    // Vitest keeps a private folder, node_modules/.vitest, that the harness user cannot open. Move what is left out of the way.
    try {
        await moveAside(workspace, path);
        return true;
    } catch {
        throw refused;
    }
}

// Earlier versions moved whole node_modules folders to .nightshift/node_modules-<uuid>, where lint reads every file of them.
// Returns how many were cleared.
export async function clearMovedModules(workspace) {
    const dir = join(workspace, ".nightshift");
    if (!await isDirectory(dir)) return 0;
    const moved = (await readdir(dir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith("node_modules-"));
    for (const { name } of moved) await removeFolder(workspace, join(dir, name));
    return moved.length;
}

// Returns how many node_modules folders are gone from their place, and of how many an unreadable part was moved aside.
export async function removeDependencies(workspace) {
    if (!await isDirectory(workspace)) return { removed: 0, kept: 0 };
    // Remove the install stamp first, so a half-finished delete cannot look like a cached install.
    await rm(join(workspace, ".nightshift", "install.sha"), { force: true });
    const found = [];
    const errors = [];
    await findNodeModules(workspace, workspace, found, errors);
    let removed = await clearMovedModules(workspace).catch((error) => {
        errors.push(error);
        return 0;
    });
    let kept = 0;
    for (const entry of found) {
        try {
            if (entry.link) await unlink(entry.path);
            else if (await removeFolder(workspace, entry.path)) kept++;
            removed++;
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length) throw errors[0];
    return { removed, kept };
}

export async function cleanWorkspace({ card, project, dataDir, reason, log, secrets }) {
    // A sweep passes no project, and its lines carry no project field.
    const fields = project === undefined ? { card } : { card, project };
    try {
        const { removed, kept } = await removeDependencies(workspacePath(dataDir, card));
        // `kept` counts the folders of which a part, such as Vitest's private .vitest folder, could not be deleted.
        if (removed) log.info("workspace_cleanup", { ...fields, details: { removed, ...(kept && { kept }), reason } });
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
