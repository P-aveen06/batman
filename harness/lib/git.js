import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { environmentSecrets, subprocessEnv } from "./config.js";
import { COMMAND_LIMITS_MS, CommandTimeoutError, runProcess } from "./run-shell.js";

const MAX_STDOUT = 16 * 1024 * 1024;
const MAX_STDERR = 16 * 1024;
const LOCK_FILES = ["index.lock", "HEAD.lock", "config.lock", "packed-refs.lock", "shallow.lock", "ORIG_HEAD.lock"];
const LOCK_TREES = ["refs", "logs"];
const TRAILER = "Nightshift-Step";
const CARD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const INSPECTION_COMMANDS = new Set(["diff", "log", "ls-files", "merge-base", "rev-list", "rev-parse", "show", "status"]);
// Git's words for failures that another try cannot fix: a refused login, a missing repository, a rejected push.
const NOT_TRANSIENT = /authentication failed|could not read (?:username|password)|not found|does not appear to be a git repository|rejected|non-fast-forward|returned error: 4\d\d|HTTP 4\d\d/iu;
// Git's words for a network problem while cloning, fetching or pushing over HTTPS.
const NETWORK = /could not resolve host|failed to connect|connection|timed out|early eof|rpc failed|returned error: 5\d\d|\btls\b|\bssl\b|remote end hung up/iu;
const ASKPASS_SCRIPT = `#!/bin/sh
case "$1" in
    [Uu]sername*) printf '%s\\n' 'x-access-token' ;;
    [Pp]assword*) printf '%s\\n' "$NIGHTSHIFT_GIT_TOKEN" ;;
    *) exit 1 ;;
esac
`;
const GIT_OPTIONS = ["-c", "core.hooksPath=/dev/null", "-c", "credential.helper=", "-c", "http.followRedirects=false"];
const HARNESS_IDENTITY = ["author", "committer"].flatMap((role) => ["-c", `${role}.name=nightshift-harness`, "-c", `${role}.email=harness@localhost`]);

export async function createAskpass({ dataDir, token }) {
    if (typeof token !== "string" || !token || /[\r\n\0]/u.test(token)) throw new Error("Invalid Git credential");
    const root = resolve(dataDir);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(root, "git-askpass-"));
    const scriptPath = join(root, "git-askpass");
    const temporary = join(dir, "askpass");
    try {
        await writeFile(temporary, ASKPASS_SCRIPT, { flag: "wx", mode: 0o700 });
        await rename(temporary, scriptPath);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
    // Keep the credential available to the runner without including it in ordinary object logs.
    return Object.freeze(Object.defineProperty({ scriptPath }, "token", { value: token }));
}

function gitEnv(askpass) {
    const env = Object.fromEntries(Object.entries(subprocessEnv()).filter(([name]) => !/^GIT_/iu.test(name)));
    env.GIT_TERMINAL_PROMPT = "0";
    if (askpass) {
        env.GIT_ASKPASS = askpass.scriptPath;
        env.NIGHTSHIFT_GIT_TOKEN = askpass.token;
    }
    return env;
}

class GitCommandError extends Error {
    constructor(message, failureKind) {
        super(message);
        this.name = "GitCommandError";
        this.failureKind = failureKind;
        this.source = "git";
    }
}

// Git exits 128 on a fatal error. A network operation is worth another try only when git's words name a network problem.
function gitFailureKind({ network, code, stderr }) {
    if (!network || code !== 128 || NOT_TRANSIENT.test(stderr)) return null;
    return NETWORK.test(stderr) ? "transient" : null;
}

// `network` marks an operation that talks to the remote. Its stderr is read only to classify a failure, and never kept.
async function run(workspace, args, { askpass, allowMissing = false, operation = args[0], timeoutMs = COMMAND_LIMITS_MS.git, network = false } = {}) {
    let stdout = "";
    let stderr = "";
    const { code, timedOut, overflow, incomplete } = await runProcess("git", [...GIT_OPTIONS, ...args], {
        cwd: workspace, env: gitEnv(askpass), timeoutMs, maxBuffer: MAX_STDOUT, onStdout: (chunk) => { stdout += chunk; },
        onStderr: network ? (chunk) => { stderr = (stderr + chunk).slice(0, MAX_STDERR); } : undefined,
    });
    if (timedOut) throw new CommandTimeoutError(`Git ${operation}`, timeoutMs, { failureKind: network ? "transient" : null, source: "git" });
    // Output cut short by the size cap, or still arriving when the command ended, is never a result.
    const cut = overflow || incomplete;
    if (!cut && code === 0) return stdout;
    if (!cut && allowMissing && code === 1) return null;
    // Child errors can include argv, stderr, and credentials. Do not retain them as a cause.
    const exit = Number.isInteger(code) && !incomplete ? ` (exit ${code})` : "";
    throw new GitCommandError(`Git ${operation} failed${exit}`, cut ? null : gitFailureKind({ network, code, stderr }));
}

function assertRepoUrl(url, askpass) {
    if (typeof url !== "string" || !url || url.startsWith("-") || /[\r\n\0]/u.test(url)) throw new Error("Invalid Git repository URL");
    if ([askpass?.token, ...environmentSecrets()].some((secret) => secret && url.includes(secret))) {
        throw new Error("Invalid Git repository URL");
    }
    if (url.includes("://")) {
        const parsed = URL.parse(url);
        if (!parsed || !["https:", "file:"].includes(parsed.protocol) || parsed.username || parsed.password ||
            parsed.search || parsed.hash) throw new Error("Invalid Git repository URL");
    } else if (url.includes(":")) {
        throw new Error("Invalid Git repository URL");
    }
}

function allowedUrl(allowedRepo) {
    return typeof allowedRepo === "string" && /^[\w.-]+\/[\w.-]+$/u.test(allowedRepo) && !allowedRepo.startsWith("./") &&
        !allowedRepo.startsWith("../") ? `https://github.com/${allowedRepo.replace(/\.git$/u, "")}.git` : allowedRepo;
}

async function configUrls(workspace, name) {
    const output = await run(workspace, ["config", "--null", "--get-all", name], { allowMissing: true });
    return output === null ? [] : output.split("\0").slice(0, -1);
}

async function assertOrigin(workspace, expected) {
    const fetchUrls = await configUrls(workspace, "remote.origin.url");
    const pushUrls = await configUrls(workspace, "remote.origin.pushurl");
    if (fetchUrls.length !== 1 || pushUrls.length > 1 || [...fetchUrls, ...pushUrls].some((url) => url !== expected)) {
        throw new Error("Git origin repository does not match the allowed repository");
    }
    for (const mode of [[], ["--push"]]) {
        const effective = await run(workspace, ["remote", "get-url", ...mode, "--all", "origin"]);
        if (effective !== `${expected}\n`) throw new Error("Git effective origin repository does not match the allowed repository");
    }
}

export async function ensureClone({ repoUrl, workspace, askpass }) {
    assertRepoUrl(repoUrl, askpass);
    const source = localPath(repoUrl);
    const target = resolve(workspace);
    if (existsSync(join(target, ".git"))) {
        await assertOrigin(target, source);
        await run(target, ["config", "core.sharedRepository", "group"]);
        await run(target, ["fetch", "--prune", "--no-recurse-submodules", "--upload-pack=git-upload-pack", "origin"], { askpass, network: true });
        return workspace;
    }
    const parent = dirname(target);
    await mkdir(parent, { recursive: true });
    const effective = await run(parent, ["ls-remote", "--get-url", "--", source]);
    if (effective !== `${source}\n`) throw new Error("Git effective clone repository does not match the requested repository");
    await run(parent, ["clone", "-c", "core.sharedRepository=group", "--no-recurse-submodules", "--", source, target], { askpass, network: true });
    return workspace;
}

function localPath(url) {
    return url.includes("://") ? url : resolve(url);
}

function sha(value) {
    if (typeof value !== "string" || !OBJECT_ID.test(value)) throw new Error("Invalid Git commit SHA");
    return value;
}

async function refSha(workspace, ref, { allowMissing = false } = {}) {
    const output = await run(workspace, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowMissing });
    return output === null ? null : sha(output.trim());
}

export function headSha(workspace) {
    return refSha(workspace, "HEAD");
}

async function branchRef(workspace, branch) {
    if (typeof branch !== "string" || !branch.startsWith("agent/")) throw new Error("Git branch must start with agent/");
    const ref = `refs/heads/${branch}`;
    await run(workspace, ["check-ref-format", ref]);
    return ref;
}

export async function prepareBranch({ workspace, cardId, attempt, integrationBranch = "agent/integration" }) {
    if (!["string", "number"].includes(typeof cardId) || !CARD_ID.test(cardId) || !Number.isSafeInteger(attempt) || attempt < 1) {
        throw new Error("Invalid Git branch attempt");
    }
    const branch = `agent/task-${cardId}`;
    const local = await branchRef(workspace, branch);
    const remote = `refs/remotes/origin/${branch}`;
    // Drop uncommitted leftovers of a failed run before switching; the card's commits stay.
    await resetTo({ workspace, sha: await headSha(workspace) });
    if (attempt === 1) {
        await run(workspace, ["switch", "--no-track", "-C", branch, `refs/remotes/origin/${integrationBranch}`]);
    } else if (await refSha(workspace, local, { allowMissing: true })) {
        await run(workspace, ["switch", "--no-guess", branch]);
    } else {
        await run(workspace, ["switch", "--no-track", "-c", branch, remote]);
    }
    return { branch, startCommit: await headSha(workspace) };
}

function stepTrailer(stepId) {
    if (typeof stepId !== "string" || !stepId || stepId !== stepId.trim() || /[\r\n\0]/u.test(stepId)) {
        throw new Error("Invalid Git step ID");
    }
    return `${TRAILER}: ${stepId}`;
}

export async function commitStep({ workspace, stepId, message }) {
    const trailer = stepTrailer(stepId);
    await run(workspace, ["add", "-A", "--", ".", ":(top,exclude).nightshift"]);
    // A tool may already have staged the harness's private files.
    await run(workspace, ["reset", "--quiet", "HEAD", "--", ":(top).nightshift"]);
    const clean = await run(workspace, ["diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv"], { allowMissing: true });
    if (clean !== null) return null;
    await run(workspace, [...HARNESS_IDENTITY, "commit", "--no-gpg-sign", "--cleanup=verbatim", "-m", message, "-m", trailer], { operation: "commit" });
    return headSha(workspace);
}

function range(startCommit) {
    return `${sha(startCommit)}..HEAD`;
}

export async function findTrailerCommit({ workspace, startCommit, stepId }) {
    const expected = stepTrailer(stepId);
    const records = (await run(workspace, ["-c", "trailer.separators=:", "log", "-z",
        `--format=%H%x00%(trailers:key=${TRAILER})`, range(startCommit), "--"], { operation: "log" })).split("\0");
    for (let i = 0; i + 1 < records.length; i += 2) {
        if (records[i + 1].split("\n").includes(expected)) return sha(records[i]);
    }
    return null;
}

export async function resetTo({ workspace, sha: target }) {
    await run(workspace, ["reset", "--hard", sha(target)]);
    await run(workspace, ["clean", "-fd", "-e", ".nightshift"]);
}

export async function trackedRemoteSha(workspace, branch) {
    await branchRef(workspace, branch);
    return refSha(workspace, `refs/remotes/origin/${branch}`, { allowMissing: true });
}

export async function pushBranch({ workspace, branch, expectedRemoteSha, askpass, allowedRepo, expectedHead }) {
    const ref = await branchRef(workspace, branch);
    const expected = expectedRemoteSha == null || expectedRemoteSha === "" ? "" : sha(expectedRemoteSha);
    const url = allowedUrl(allowedRepo);
    assertRepoUrl(url, askpass);
    await assertOrigin(workspace, localPath(url));
    const head = await headSha(workspace);
    if (expectedHead !== undefined && head !== expectedHead) throw new Error("Git HEAD changed after validation checks");
    const output = await run(workspace, ["ls-remote", "--refs", "--upload-pack=git-upload-pack", "--", "origin", ref], { askpass, network: true });
    const remote = readRemoteSha(output, ref);
    if (remote === head) return head;
    if (remote !== expected) throw new Error("Git remote branch changed (force-with-lease expectation failed)");
    await run(workspace, ["push", "--no-mirror", "--no-follow-tags", "--recurse-submodules=no", "--receive-pack=git-receive-pack",
        `--force-with-lease=${ref}:${expected}`, "--", "origin", `HEAD:${ref}`], { askpass, network: true });
    return head;
}

export class IntegrationConflictError extends Error {
    constructor() { super("Integration branch conflicts with main; needs you"); this.name = "IntegrationConflictError"; }
}

export async function ensureIntegrationBranch({ workspace, integrationBranch, baseBranch, askpass, allowedRepo }) {
    const baseRef = `refs/remotes/origin/${baseBranch}`;
    const integrationRef = await branchRef(workspace, integrationBranch);
    const remoteRef = `refs/remotes/origin/${integrationBranch}`;
    const old = await refSha(workspace, remoteRef, { allowMissing: true });
    if (!old) {
        await run(workspace, ["switch", "--no-track", "-C", integrationBranch, baseRef]);
        const created = await pushBranch({ workspace, branch: integrationBranch, expectedRemoteSha: null, askpass, allowedRepo });
        await run(workspace, ["update-ref", integrationRef, created]);
        await run(workspace, ["update-ref", remoteRef, created]);
        return;
    }
    try {
        await run(workspace, ["merge-base", "--is-ancestor", baseRef, remoteRef]);
        return;
    } catch { /* main has advanced beyond the integration branch */ }
    await run(workspace, ["switch", "--no-track", "-C", integrationBranch, remoteRef]);
    try { await run(workspace, [...HARNESS_IDENTITY, "merge", "--no-ff", "--no-edit", baseRef]); }
    catch {
        await run(workspace, ["merge", "--abort"]).catch(() => {});
        throw new IntegrationConflictError();
    }
    const merged = await pushBranch({ workspace, branch: integrationBranch, expectedRemoteSha: old, askpass, allowedRepo });
    await run(workspace, ["update-ref", integrationRef, merged]);
    await run(workspace, ["update-ref", remoteRef, merged]);
}

function readRemoteSha(output, ref) {
    if (output === "") return "";
    const [value, name, ...rest] = output.trimEnd().split("\t");
    if (name !== ref || rest.length) throw new Error("Unexpected Git remote branch response");
    return sha(value);
}

export async function commitsSince({ workspace, startCommit }) {
    const fields = (await run(workspace, ["log", "--reverse", "-z", "--format=%H%x00%s", range(startCommit), "--"])).split("\0");
    const commits = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
        commits.push({ sha: sha(fields[index]), subject: fields[index + 1] });
    }
    return commits;
}

// For trusted local inspection only. Network operations must use the guarded helpers above.
export async function gitIn(workspace, args, { timeoutMs } = {}) {
    if (!Array.isArray(args) || !INSPECTION_COMMANDS.has(args[0])) throw new Error("Git inspection command is not allowed");
    return run(workspace, args, { operation: "inspection", timeoutMs });
}

const statOrNull = (path) => lstat(path).catch(() => null);

// Symbolic links are never followed, so only lock files inside the repository are listed.
async function lockFilesUnder(dir) {
    if (!(await statOrNull(dir))?.isDirectory()) return [];
    const found = [];
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) found.push(...await lockFilesUnder(path));
        else if (entry.isFile() && entry.name.endsWith(".lock")) found.push(path);
    }
    return found;
}

// A Git command killed mid-way leaves its lock file, and every later Git call then fails. Only the card's own repository
// calls this, and only when nothing else runs in it.
export async function clearStaleLocks(workspace) {
    const gitDir = join(workspace, ".git");
    if (!(await statOrNull(gitDir))?.isDirectory()) return 0;
    const named = [];
    for (const name of LOCK_FILES) {
        if ((await statOrNull(join(gitDir, name)))?.isFile()) named.push(join(gitDir, name));
    }
    const trees = await Promise.all(LOCK_TREES.map((tree) => lockFilesUnder(join(gitDir, tree))));
    const removed = await Promise.all([...named, ...trees.flat()].map((path) => rm(path).then(() => true, () => false)));
    return removed.filter(Boolean).length;
}
