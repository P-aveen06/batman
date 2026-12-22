import { entrypoint } from "@future-agi/omega-core";
import { runShipper } from "../agents/shipper.js";
import { BlockedError, pullLinks } from "../lib/blockers.js";
import { idempotencyKey } from "../lib/board-client.js";
import { readHarnessConfig } from "../lib/config.js";
import { commitsSince, gitIn } from "../lib/git.js";
import { createGitHub, MergeRejectedError } from "../lib/github.js";
import { jobStep, requireArtifact, tokenCount } from "../lib/job-step.js";
import { escapeMentions } from "../lib/sanitize.js";

export const VERSION = 2;
export const STEPS = ["01-write-pr", "02-ready-pr", "03-merge-card", "04-update-morning-pr", "05-post-link"];

function shipArtifacts(run, attempt) {
    const required = (job, name) => requireArtifact(run.read(job, attempt, name), name);
    const { startCommit } = requireArtifact(run.manifestFor("build", attempt), "Build manifest");
    const { plan } = required("build", "plan");
    const { remarks, diffFacts } = required("build", "remarks");
    const { branch, checks, gate } = required("validation", "checks");
    const pr = required("validation", "pr");
    const tokensByAgent = { ...required("build", "tokens"), ...required("validation", "tokens") };
    return { startCommit, plan, remarks, diffFacts, branch, checks, gate, pr, tokensByAgent };
}

async function write(run, config, github, card, shipper, options) {
    const { startCommit, plan, remarks, diffFacts, checks, gate, pr, tokensByAgent, branch } = shipArtifacts(run, card.attempt);
    const commits = await commitsSince({ workspace: run.workspace, startCommit });
    const { result, tokens } = await run.callAgent("shipper", shipper, {
        card, plan, remarks, commits, diffFacts: { diffStat: diffFacts.diffStat }, ...options,
        facts: { checks, gate, tokensByAgent, attemptsUsed: card.attempt, repoUrl: config.repoUrl, boardHost: new URL(config.boardUrl).host },
    });
    await github.updatePull({ number: pr.number, title: result.title, body: result.body });
    run.save("tokens", { shipper: tokenCount(tokens) });
    return { ...pr, branch };
}

function remember(run, artifact) {
    run.save("merge", artifact);
    return artifact;
}

async function mergeCard(run, github, config, card, { number, url }) {
    const saved = run.readOwn("merge");
    if (saved?.mergeSha) return saved;
    const checks = requireArtifact(run.read("validation", card.attempt, "checks"), "Validation checks");
    try {
        // mergePull returns the existing merge when GitHub already merged this PR (idempotent re-run).
        const result = await github.mergePull({ number, sha: checks.head, title: `${card.title} (#${number})` });
        const mergeSha = result.sha ?? result.merge_commit_sha;
        if (!/^[0-9a-f]{40}$/u.test(mergeSha ?? "")) throw new Error("GitHub merge response has no commit SHA");
        return remember(run, { mergeSha });
    } catch (error) {
        if (error instanceof MergeRejectedError) {
            return { outcome: "failed", remarks: "Could not merge into the integration branch; needs you", blocker: { code: "merge_conflict", step: STEPS[2], links: pullLinks(url) } };
        }
        throw error;
    }
}

const cell = (text) => String(text ?? "").replace(/[|\r\n]+/gu, " ").trim();

// A card from an old board has no project_id. It belongs to the project whose repo is the env repo.
function belongsToProject(config, task) {
    if (task.project_id === undefined || task.project_id === null) return config.projectIsBase !== false;
    return task.project_id === config.project;
}

// Board tasks of this project, or null when the board cannot be reached. Board data is supplementary to the PR facts.
async function boardTasks(config) {
    try {
        const response = await fetch(`${config.boardUrl}/api/tasks`, { redirect: "error" });
        if (!response.ok) return null;
        const columns = await response.json();
        return Object.values(columns ?? {}).flat()
            .filter((task) => task && typeof task === "object" && belongsToProject(config, task));
    } catch {
        return null;
    }
}

// PR number -> board task, for tasks whose pr_url points at this repo.
function tasksByPr(tasks, repo) {
    const byNumber = new Map();
    for (const task of tasks) {
        const match = /^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/u.exec(prPath(task.pr_url));
        if (match && match[1].toLowerCase() === repo.toLowerCase() && !byNumber.has(Number(match[2]))) {
            byNumber.set(Number(match[2]), task);
        }
    }
    return byNumber;
}

function prPath(prUrl) {
    try {
        return new URL(prUrl).pathname;
    } catch {
        return "";
    }
}

async function cardRows(github, pulls, tasks) {
    const rows = [];
    for (const pull of pulls) {
        const detail = await github.getPull({ number: pull.number });
        const task = tasks.get(pull.number);
        const title = task?.title || pull.title;
        const attempts = task?.attempt ?? pull.body?.match(/Attempts(?: used)?:\s*(\d+)/iu)?.[1] ?? "-";
        rows.push(`| ${cell(title)} | [#${pull.number}](${pull.html_url}) | ${detail.changed_files ?? 0} | ${cell(attempts)} | passed |`);
    }
    return rows;
}

function needsYou(tasks) {
    return tasks.filter((task) => task.run_status === "needs_you").slice(0, 20)
        .map((task) => `- ${cell(task.title)}: ${cell(task.needs_you_reason || "Needs attention")}`);
}

async function morning(run, github, config) {
    const { workspace } = run;
    const base = `refs/remotes/origin/${config.baseBranch}`;
    const integration = `refs/remotes/origin/${config.integrationBranch}`;
    const mergeBase = (await gitIn(workspace, ["merge-base", base, integration])).trim();
    const since = (await gitIn(workspace, ["show", "-s", "--format=%cI", mergeBase])).trim();
    const pulls = await github.listMergedInto({ base: config.integrationBranch, since });
    const tasks = await boardTasks(config);
    const rows = await cardRows(github, pulls, tasksByPr(tasks ?? [], config.repo));
    const needs = needsYou(tasks ?? []);
    const body = escapeMentions(run.clean(["## Cards merged", "| Card | PR | Files changed | Attempts | Gate |", "| --- | --- | ---: | ---: | --- |", ...rows,
        "", "## Needs you", ...(needs.length ? needs : ["- None"])].join("\n")));
    const title = "Nightshift: integration -> main";
    const existing = await github.findPull({ branch: config.integrationBranch, base: config.baseBranch });
    if (existing) return github.updatePull({ number: existing.number, title, body });
    return github.openPull({ head: config.integrationBranch, base: config.baseBranch, title, body, draft: false });
}

async function postLink(run, { number, url, branch }) {
    const kind = "pr_ready";
    const key = idempotencyKey({ card: run.card, threadId: run.threadId, step: STEPS[4], kind });
    const details = { pr_url: url, pr_number: number };
    await run.board.event(run.card, run.leaseEpoch, {
        kind, summary: `PR ready: ${url}`, details, actor: "harness", idempotency_key: key,
    });
    return { outcome: "done", ...details, branch };
}

export function create({ journal, agents = {}, config = readHarnessConfig(), provider, githubApiUrl } = {}) {
    if (!config.githubToken) throw new BlockedError("credentials", "GITHUB_TOKEN is required for shipping");
    const github = createGitHub({ token: config.githubToken, repo: config.repo, apiUrl: githubApiUrl,
        baseBranch: config.baseBranch, integrationBranch: config.integrationBranch });
    const { runShipper: shipper = runShipper } = agents;
    const options = { provider, limits: config.limits };
    const writeStep = jobStep(STEPS[0], config, (run, card) => write(run, config, github, card, shipper, options));
    const readyStep = jobStep(STEPS[1], config, async (_run, number) => { await github.markReady({ number }); return "ready"; });
    const mergeStep = jobStep(STEPS[2], config, (run, card, pr) => mergeCard(run, github, config, card, pr));
    const morningStep = jobStep(STEPS[3], config, (run) => morning(run, github, config));
    const linkStep = jobStep(STEPS[4], config, postLink);
    return entrypoint({ name: "ship", journal }, async ({ card }) => {
        const pr = await writeStep(card);
        await readyStep(pr.number);
        const merged = await mergeStep(card, pr);
        if (merged.outcome === "failed") return merged;
        await morningStep();
        return linkStep(pr);
    });
}
