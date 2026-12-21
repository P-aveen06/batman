import { entrypoint } from "@future-agi/omega-core";
import { runShipper } from "../agents/shipper.js";
import { idempotencyKey } from "../lib/board-client.js";
import { readHarnessConfig } from "../lib/config.js";
import { commitsSince } from "../lib/git.js";
import { createGitHub } from "../lib/github.js";
import { jobStep, requireArtifact, tokenCount } from "../lib/job-step.js";

export const VERSION = 1;
export const STEPS = ["01-write-pr", "02-ready-pr", "03-post-link"];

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

async function postLink(run, { number, url, branch }) {
    const kind = "pr_ready";
    const key = idempotencyKey({ card: run.card, threadId: run.threadId, step: STEPS[2], kind });
    const details = { pr_url: url, pr_number: number };
    await run.board.event(run.card, run.leaseEpoch, {
        kind, summary: `PR ready: ${url}`, details, actor: "harness", idempotency_key: key,
    });
    return { outcome: "done", ...details, branch };
}

export function create({ journal, agents = {}, config = readHarnessConfig(), provider, githubApiUrl } = {}) {
    if (!config.githubToken) throw new Error("GITHUB_TOKEN is required for shipping");
    const github = createGitHub({ token: config.githubToken, repo: config.repo, apiUrl: githubApiUrl });
    const { runShipper: shipper = runShipper } = agents;
    const options = { provider, limits: config.limits };
    const writeStep = jobStep(STEPS[0], config, (run, card) => write(run, config, github, card, shipper, options));
    const readyStep = jobStep(STEPS[1], config, async (_run, number) => {
        await github.markReady({ number });
        return "ready";
    });
    const linkStep = jobStep(STEPS[2], config, postLink);
    return entrypoint({ name: "ship", journal }, async ({ card }) => {
        const pr = await writeStep(card);
        await readyStep(pr.number);
        return linkStep(pr);
    });
}
