import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function git(repoDir, args) {
    const { stdout } = await exec("git", ["--literal-pathspecs", ...args], { cwd: repoDir, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
}

async function commit(repoDir, ref) {
    if (typeof ref !== "string" || !ref || ref.includes("\0")) {
        throw new TypeError("Expected a Git commit reference.");
    }
    return (await git(repoDir, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).trim();
}

export async function resolveRange(repoDir, startCommit, headCommit) {
    const [start, head] = await Promise.all([commit(repoDir, startCommit), commit(repoDir, headCommit)]);
    return { start, head, range: `${start}..${head}` };
}

export function readDiff(repoDir, range, path) {
    return git(repoDir, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=3", range, "--", ...(path === undefined ? [] : [path])]);
}

export function diffRows(text) {
    return text ? text.replace(/\n$/u, "").split("\n") : [];
}
