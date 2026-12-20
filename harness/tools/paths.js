import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, win32 } from "node:path";

const BLOCKED = new Set([".git", "node_modules", "dist", "coverage", "package-lock.json"]);

export function isRepoPath(path) {
    return typeof path === "string" && path.length > 0 && !path.includes("\0") &&
        !isAbsolute(path) && !win32.isAbsolute(path) && !path.includes("\\") &&
        path.toLowerCase().split("/").every((part) => part !== ".." && !BLOCKED.has(part) && !part.startsWith(".env"));
}

export async function resolveRepoPath(repoDir, path) {
    if (!isRepoPath(path)) {
        throw new Error("Path is outside the repository or is excluded.");
    }
    const root = await realpath(repoDir);
    const file = await realpath(resolve(root, path));
    if (!isRepoPath(relative(root, file))) {
        throw new Error("Path resolves outside the repository or into an excluded location.");
    }
    return file;
}
