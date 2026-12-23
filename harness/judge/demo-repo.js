import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { subprocessEnv } from "../lib/config.js";
import { COMMAND_LIMITS_MS, runProcess } from "../lib/run-shell.js";
import { bareRepo } from "./settings.js";

const TEMPLATE = fileURLToPath(new URL("./demo-app/", import.meta.url));
const IDENTITY = ["-c", "user.name=Batman judge run", "-c", "user.email=simulated@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
const MAX_DIFF = 200_000;

export async function git(cwd, ...args) {
    let stdout = "";
    const env = Object.fromEntries(Object.entries(subprocessEnv()).filter(([name]) => !name.startsWith("GIT_")));
    const { code } = await runProcess("git", [...IDENTITY, ...args], {
        cwd, env, timeoutMs: COMMAND_LIMITS_MS.git, onStdout: (chunk) => { stdout += chunk; },
    });
    if (code !== 0) throw new Error(`git ${args[0]} failed in the demo repo`);
    return stdout.trim();
}

// A bare repo on this computer takes the place of the repo on GitHub. It is built aside and moved into place, so a start
// that was cut off never leaves half a repo.
export async function createDemoRepo(dir, id) {
    const target = bareRepo(dir, id);
    if (existsSync(target)) return;
    const work = join(dir, "repos", `${id}.new`);
    const seed = join(work, "seed");
    const bare = join(work, "bare.git");
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    await cp(TEMPLATE, seed, { recursive: true });
    await git(work, "init", "--quiet", "--initial-branch=main", seed);
    await git(seed, "add", "-A");
    await git(seed, "commit", "--quiet", "-m", "Starter app for the judge run");
    await git(work, "clone", "--quiet", "--bare", seed, bare);
    await rename(bare, target);
    await rm(work, { recursive: true, force: true });
}

export async function demoRepoIds(dir) {
    const names = await readdir(join(dir, "repos")).catch(() => []);
    return names.filter((name) => name.endsWith(".git")).map((name) => name.slice(0, -4));
}

export async function branchSha(repo, branch) {
    return await git(repo, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`) || null;
}

// What GitHub's squash merge does: one new commit on the base branch with the files of the pull request.
// Null when the base has moved on, which GitHub would call a conflict.
export async function squashMerge(repo, { base, head, title }) {
    const [baseSha, headSha] = [await branchSha(repo, base), await branchSha(repo, head)];
    if (!baseSha || !headSha || await git(repo, "merge-base", baseSha, headSha) !== baseSha) return null;
    const commit = await git(repo, "commit-tree", `${headSha}^{tree}`, "-p", baseSha, "-m", title);
    await git(repo, "update-ref", `refs/heads/${base}`, commit, baseSha);
    return commit;
}

export async function diffOf(repo, base, head) {
    const text = await git(repo, "diff", "--no-ext-diff", "--no-textconv", `${base}...${head}`);
    return text.slice(0, MAX_DIFF);
}
