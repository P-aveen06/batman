import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { createRecordingClient, isReportedGate, recordCase, SONAR_PROJECT } from "./record.js";

const exec = promisify(execFile);
const DIR = dirname(fileURLToPath(import.meta.url));
const OWNER = "P-aveen06";
const REPO = "nightshift-todo-app";
const REPOSITORY = `${OWNER}/${REPO}`;
const BASE = "adc997680bac0bed7f406170c4e56fd3bbbcad48";
const CLONE_URL = `https://github.com/${REPOSITORY}`;
const ORIGINS = new Set([CLONE_URL, `git@github.com:${REPOSITORY}`, `ssh://git@github.com/${REPOSITORY}`]);
const API_REPO = `repos/${REPOSITORY}`;
const API_PULLS = `${API_REPO}/pulls`;
const POLL_INTERVAL = 20_000;
const POLL_TIMEOUT = 15 * 60_000;
const CASES = Array.from({ length: 9 }, (_, index) => `G${index + 1}`);
const USAGE = "Usage: make-prs.js [--cases G1,G2] [--dry-run]";

function subprocessEnv(program) {
    const env = { ...process.env };
    delete env.SONAR_TOKEN;
    delete env.OPENCODE_API_KEY;
    delete env.OPENAI_API_KEY;
    if (program === "git") {
        for (const key of Object.keys(env)) {
            if (key.toUpperCase().startsWith("GIT_")) {
                delete env[key];
            }
        }
    }
    return { ...env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
}

async function command(program, args, cwd) {
    const { stdout } = await exec(program, args, { cwd, env: subprocessEnv(program) });
    return stdout.trim();
}

// Child-process errors, response bodies and arbitrary exception text may contain credentials.
async function step(message, run) {
    try {
        return await run();
    } catch {
        throw new Error(message);
    }
}

function options(args) {
    let values;
    try {
        ({ values } = parseArgs({ args, options: { cases: { type: "string" }, "dry-run": { type: "boolean" } } }));
    } catch {
        throw new Error(USAGE);
    }
    const selected = values.cases?.split(",") ?? CASES;
    if (selected.some((id) => !CASES.includes(id))) {
        throw new Error(USAGE);
    }
    return { selected: [...new Set(selected)], dryRun: values["dry-run"] };
}

function planCases(dir, selected, now) {
    const minute = new Date(now).toISOString().slice(0, 16).replace(/[-T:]/gu, "");
    return selected.map((id) => {
        const caseDir = join(dir, "fixtures", id);
        const branch = `eval/gk-${id.toLowerCase()}-${minute}`;
        return { id, caseDir, branch, ref: `refs/heads/${branch}`, patch: join(caseDir, "patch.diff") };
    });
}

async function exists(path) {
    try {
        return await lstat(path);
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
        return null;
    }
}

async function checkOrigin(git, cwd) {
    for (const args of [
        ["config", "--get-all", "remote.origin.url"],
        ["remote", "get-url", "--all", "origin"],
        ["remote", "get-url", "--push", "--all", "origin"],
    ]) {
        const url = await step("Could not verify the sample clone's origin.", () => git(args, cwd));
        if (!ORIGINS.has(url.trim().replace(/\.git$/u, ""))) {
            throw new Error("Refusing to use a sample clone with an unexpected origin or push URL.");
        }
    }
}

async function prepareClone(dir, git) {
    const cache = await step("Could not prepare the sample cache.", async () => {
        const path = join(await realpath(dir), ".cache");
        await mkdir(path, { recursive: true });
        if (await realpath(path) !== path) {
            throw new Error();
        }
        return path;
    });
    const repoDir = join(cache, REPO);
    const existing = await step("Could not inspect the sample clone.", () => exists(repoDir));
    if (!existing) {
        await step("Could not clone the sample repo.", () => git(["clone", "--no-checkout", "--", CLONE_URL, repoDir], cache));
    }
    await step("Expected a standalone sample clone in the cache.", async () => {
        if (await realpath(repoDir) !== repoDir || !(await lstat(join(repoDir, ".git"))).isDirectory() ||
            await git(["rev-parse", "--show-toplevel"], repoDir) !== repoDir) {
            throw new Error();
        }
    });
    await checkOrigin(git, repoDir);
    if (existing) {
        await step("Could not fetch the sample clone.", () => git(["fetch", "--no-recurse-submodules", "origin"], repoDir));
    }
    return { cache, repoDir };
}

const github = (gh, ...args) => gh(["api", "--hostname", "github.com", ...args]);

async function defaultBranch(gh) {
    const branch = await step("Could not read the sample repo's default branch.", async () =>
        JSON.parse(await github(gh, "--method", "GET", API_REPO)).default_branch);
    if (typeof branch !== "string" || !branch) {
        throw new Error("GitHub did not report a default branch for the sample repo.");
    }
    return branch;
}

async function readSonar(fetch, token, endpoint, params, remaining) {
    if (remaining <= 0) {
        return undefined;
    }
    const url = new URL(`/api/${endpoint}`, "https://sonarqube.us");
    url.search = new URLSearchParams(params);
    let response;
    try {
        response = await fetch(url.href, { method: "GET", headers: { Authorization: `Bearer ${token}` },
            redirect: "error", signal: AbortSignal.timeout(Math.min(30_000, remaining)) });
    } catch {
        return undefined;
    }
    const { status } = response;
    if (status === 404 || status === 429 || status >= 500) {
        return undefined;
    }
    if (!response.ok) {
        throw new Error(`Sonar ${endpoint}: HTTP ${status}.`);
    }
    return step(`Sonar ${endpoint}: invalid JSON.`, () => response.json());
}

async function findGate(read, pr, sha) {
    const pulls = await read("project_pull_requests/list", { project: SONAR_PROJECT });
    const entry = pulls?.pullRequests?.find(({ key }) => String(key) === String(pr));
    if (entry?.commit?.sha === sha) {
        const status = entry.status?.qualityGateStatus;
        if (status !== undefined) {
            return isReportedGate(status);
        }
        const gate = await read("qualitygates/project_status", { projectKey: SONAR_PROJECT, pullRequest: pr });
        return isReportedGate(gate?.projectStatus?.status);
    }

    // Some responses omit commit metadata. A completed CE task can pin the gate to an analysis ID instead.
    const result = await read("ce/component", { component: SONAR_PROJECT, pullRequest: pr });
    const task = result?.current;
    if (task?.status !== "SUCCESS" || task.revision !== sha || !task.analysisId) {
        return false;
    }
    const gate = await read("qualitygates/project_status", { analysisId: task.analysisId });
    return isReportedGate(gate?.projectStatus?.status);
}

async function waitForGate(pr, sha, { sonar, token, sleep, clock }) {
    const deadline = clock() + POLL_TIMEOUT;
    const read = (endpoint, params) => readSonar(sonar, token, endpoint, params, deadline - clock());
    while (clock() < deadline) {
        const nextPoll = clock() + POLL_INTERVAL;
        if (await findGate(read, pr, sha) && clock() < deadline) {
            return;
        }
        const delay = Math.min(nextPoll, deadline) - clock();
        if (delay > 0) {
            await sleep(delay);
        }
    }
    throw new Error("Timed out after 15 minutes waiting for Sonar to report a quality gate for the PR head.");
}

async function openPull(gh, { id, branch }, base) {
    return step("Could not open a draft PR.", async () => JSON.parse(await github(gh, "--method", "POST", API_PULLS,
        "-f", `title=[eval] Gatekeeper ${id}`, "-f", "body=Temporary Gatekeeper eval PR; it will be closed after recording.",
        "-f", `head=${branch}`, "-f", `base=${base}`, "-F", "draft=true")));
}

const isPrNumber = (number) => Number.isSafeInteger(number) && number > 0;

async function findOpenPull(gh, branch, sha) {
    const pulls = await step("Could not check whether the draft PR was opened.", async () =>
        JSON.parse(await github(gh, "--method", "GET", API_PULLS, "-f", `head=${OWNER}:${branch}`, "-f", "state=open")));
    return pulls.find(({ number, head }) => isPrNumber(number) && head?.ref === branch && head?.sha === sha)?.number;
}

// Only create a new ref, and only delete it if it still points to our commit.
function push(git, cwd, ref, expected, ...args) {
    return git(["-c", "remote.origin.mirror=false", "push", "--no-follow-tags", "--recurse-submodules=no",
        `--force-with-lease=${ref}:${expected}`, ...args], cwd);
}

async function commitPatch(plan, state, { git, cache, repoDir }) {
    state.worktree = await step("Could not allocate a sample worktree.", () => mkdtemp(join(cache, "gk-")));
    await step("Could not create the case branch at the sample base commit.", () =>
        git(["worktree", "add", "-b", plan.branch, "--", state.worktree, BASE], repoDir));
    state.hasBranch = true;
    await step("Could not apply the fixture patch.", () => git(["apply", "--index", "--", plan.patch], state.worktree));
    await step("Could not commit the fixture patch.", () => git(["-c", "user.name=Gatekeeper Eval",
        "-c", "user.email=gatekeeper-eval@example.invalid", "commit", "--no-gpg-sign", "-m", `[eval] Gatekeeper ${plan.id}`], state.worktree));
    state.sha = await step("Could not read the case commit SHA.", () => git(["rev-parse", "HEAD"], state.worktree));
    if (!/^[a-f\d]{40}$/u.test(state.sha)) {
        state.sha = undefined;
        throw new Error("Git did not report a valid case commit SHA.");
    }
}

async function makeRecording(plan, state, runners) {
    const { git, gh, base, sonar, sleep, token } = runners;
    await commitPatch(plan, state, runners);
    state.pushAttempted = true;
    await step("Could not push the case branch.", () => push(git, state.worktree, plan.ref, "", "origin", `${plan.ref}:${plan.ref}`));

    state.openAttempted = true;
    const pull = await openPull(gh, plan, base);
    if (isPrNumber(pull?.number)) {
        state.pr = pull.number;
    }
    if (!state.pr || pull.head?.sha !== state.sha) {
        throw new Error("GitHub did not confirm the draft PR and its expected head SHA.");
    }
    await waitForGate(state.pr, state.sha, runners);
    const client = createRecordingClient({ token, fetch: sonar, sleep });
    state.count = await step("Could not record Sonar fixtures.", () => recordCase({ caseDir: plan.caseDir, pr: state.pr, client }));
}

async function cleanCase({ branch, ref }, state, { gh, git, repoDir }) {
    const errors = [];
    async function attempt(message, run) {
        try {
            await run();
        } catch {
            errors.push(message);
        }
    }
    if (state.openAttempted && !state.pr) {
        await attempt("Could not check whether the draft PR was opened.", async () => {
            state.pr = await findOpenPull(gh, branch, state.sha);
        });
    }
    if (state.pr) {
        await attempt("Could not close the draft PR.", () =>
            github(gh, "--method", "PATCH", `${API_PULLS}/${state.pr}`, "-f", "state=closed", "--silent"));
    }
    if (state.pushAttempted) {
        await attempt("Could not delete the remote case branch.", () => push(git, repoDir, ref, state.sha, "--delete", "origin", ref));
    }
    if (state.hasBranch) {
        await attempt("Could not remove the local worktree.", () =>
            git(["worktree", "remove", "--force", "--", state.worktree], repoDir));
        await attempt("Could not delete the local case branch.", () => git(["branch", "-D", "--", branch], repoDir));
    } else if (state.worktree) {
        await attempt("Could not remove the unused worktree directory.", () => rmdir(state.worktree));
    }
    return errors;
}

async function recordPlan(plan, runners) {
    const state = {};
    const errors = [];
    try {
        await makeRecording(plan, state, runners);
    } catch (error) {
        errors.push(error.message);
    } finally {
        errors.push(...await cleanCase(plan, state, runners));
    }
    return { id: plan.id, pr: state.pr, sha: state.sha, count: state.count, errors };
}

function summary({ id, pr, sha, count, errors }) {
    const recorded = count === undefined ? "" : `recorded ${count} files`;
    const details = [recorded, ...errors].filter(Boolean).join("; ");
    const prLabel = pr === undefined ? "—" : `#${pr}`;
    return `${id}: PR ${prLabel}, SHA ${sha ?? "—"}; ${details}`;
}

export async function runMakePrs({ dir = DIR, args = [], token, clock = Date.now, sleep = setTimeout,
    git = (argv, cwd) => command("git", argv, cwd), gh = (argv) => command("gh", argv),
    sonar = globalThis.fetch, log = console.log } = {}) {
    const { selected, dryRun } = options(args);
    const root = resolve(dir);
    const plans = planCases(root, selected, clock());
    if (dryRun) {
        for (const { id, branch, patch } of plans) {
            log(`${id}: ${branch}; patch ${patch}; remote origin (${CLONE_URL})`);
        }
        return true;
    }

    let runners;
    try {
        const auth = token?.trim();
        if (!auth) {
            throw new Error("SONAR_TOKEN is required to record real fixtures.");
        }
        const clone = await prepareClone(root, git);
        runners = { ...clone, base: await defaultBranch(gh), token: auth, git, gh, sonar, clock, sleep };
    } catch (error) {
        for (const { id } of plans) {
            log(summary({ id, errors: [error.message] }));
        }
        return false;
    }

    let passed = true;
    for (const plan of plans) {
        const result = await recordPlan(plan, runners);
        log(summary(result));
        passed &&= result.errors.length === 0;
    }
    return passed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const passed = await runMakePrs({ args: process.argv.slice(2), token: process.env.SONAR_TOKEN });
        process.exitCode = passed ? 0 : 1;
    } catch (error) {
        console.error(`gatekeeper make-prs: ${error.message}`);
        process.exitCode = 1;
    }
}
