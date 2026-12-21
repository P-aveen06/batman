import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertWritableForInstall } from "./workspace-permissions.js";

async function readIfPresent(path, encoding) {
    try {
        return await readFile(path, encoding);
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}

async function installState(workspace) {
    const dir = join(workspace, ".nightshift");
    const stamp = join(dir, "install.sha");
    const lock = await readIfPresent(join(workspace, "package-lock.json"));
    // A stamp from the production environment may describe an install without devDependencies.
    const hash = lock && createHash("sha256").update("app-env-v1\0").update(lock).digest("hex");
    const cached = hash && statSync(join(workspace, "node_modules"), { throwIfNoEntry: false })?.isDirectory() &&
        (await readIfPresent(stamp, "utf8"))?.trim() === hash;
    return { dir, stamp, hash, cached };
}

export async function hasStaleDependencyInstall(workspace) {
    const { hash, cached } = await installState(workspace);
    return Boolean(hash && !cached);
}

export async function installDependencies(workspace, command, runInstall) {
    if (!command) return { pass: true, output: "" };
    const { dir, stamp, hash, cached } = await installState(workspace);
    if (cached) return { pass: true, output: "" };

    await assertWritableForInstall(workspace);
    if (hash) await mkdir(dir, { recursive: true, mode: 0o2770 });
    await rm(stamp, { force: true });
    const result = await runInstall(command, workspace);
    if (result.pass && hash) await writeFile(stamp, `${hash}\n`, { flag: "wx", mode: 0o600 });
    return result;
}
