import { constants } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { join } from "node:path";

async function checkAccess(path, mode) {
    try {
        await access(path, mode);
    } catch (error) {
        if (!["EACCES", "EPERM", "EROFS"].includes(error.code)) throw error;
        throw new Error(`workspace file not group-writable: ${path}; check sudoers umask`);
    }
}

export async function assertWritableForInstall(workspace) {
    const dirs = [workspace];
    while (dirs.length) {
        const dir = dirs.pop();
        await checkAccess(dir, constants.R_OK | constants.W_OK | constants.X_OK);
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            // Git and harness state have their own sharing rules. npm unlinks links, not their targets.
            if ((dir === workspace && [".git", ".nightshift"].includes(entry.name)) || entry.isSymbolicLink()) continue;
            const path = join(dir, entry.name);
            if (entry.isDirectory()) dirs.push(path);
            else await checkAccess(path, constants.W_OK);
        }
    }
}
