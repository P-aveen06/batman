import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { entrypoint } from "@future-agi/omega-core";
import { runBuilder } from "../agents/builder.js";
import { runPlanner } from "../agents/planner.js";
import { addTokens } from "../lib/agent-events.js";
import { idempotencyKey } from "../lib/board-client.js";
import { readHarnessConfig } from "../lib/config.js";
import { commitStep, createAskpass, ensureClone, findTrailerCommit, headSha, prepareBranch, resetTo, trackedRemoteSha } from "../lib/git.js";
import { runWorkspaceChecks } from "../lib/job-checks.js";
import { jobStep, tokenCount } from "../lib/job-step.js";
import { reapStaleTirion, runTirion, tirionSessionTokens } from "../lib/tirion.js";

export const VERSION = 1;
export const STEPS = ["01-prepare-branch", "02-plan", "03-run-tirion", "04-check", "05-fix-if-needed", "06-remarks"];

async function prepare(run, config, card) {
    const { workspace, state, threadId } = run;
    const askpass = config.githubToken ? await createAskpass({ dataDir: config.dataDir, token: config.githubToken }) : undefined;
    await ensureClone({ repoUrl: config.repoUrl, workspace, askpass });
    const prepared = await prepareBranch({ workspace, cardId: card.id, attempt: card.attempt });
    const expectedRemoteSha = await trackedRemoteSha(workspace, prepared.branch);
    state.writeManifest(card.id, threadId, { ...state.readManifest(card.id, threadId), startCommit: prepared.startCommit });
    return { ...prepared, expectedRemoteSha };
}

function previousAttempt(run, card) {
    if (card.attempt === 1) return undefined;
    const previous = card.attempt - 1;
    return {
        acceptanceChecks: card.acceptance_checks,
        fixBrief: run.read("validation", previous, "fix-brief")?.markdown,
        findings: run.read("validation", previous, "findings"),
    };
}

async function planStep(run, card, planner, options) {
    let planned = run.readOwn("plan");
    if (planned === null) {
        const previous = previousAttempt(run, card);
        try {
            const { result, tokens } = await run.callAgent("planner", planner, {
                card, repoDir: run.workspace, attempt: card.attempt, previous, ...options,
            });
            if (result.plan.needsHuman.value) return { failure: result.plan.needsHuman.reason || "Planner needs human input" };
            const acceptanceChecks = previous?.acceptanceChecks ?? result.acceptanceChecks;
            planned = { ...result, acceptanceChecks, plan: { ...result.plan, acceptanceChecks }, tokens };
        } catch (error) {
            return { failure: run.errorText(error) };
        }
        run.save("plan", planned);
    } else {
        addTokens(run.usage, planned.tokens);
    }
    if (card.attempt === 1) {
        const key = idempotencyKey({ card, threadId: run.threadId, step: STEPS[1], kind: "acceptance_checks" });
        await run.board.saveAcceptanceChecks(card.id, run.leaseEpoch, planned.acceptanceChecks, key);
    }
    return planned;
}

async function implement(run, config, stepId, startCommit, briefText, message) {
    const { workspace, threadId, leaseSignal, log } = run;
    const name = `tirion-${stepId}`;
    const previous = await findTrailerCommit({ workspace, startCommit, stepId });
    if (previous) {
        const saved = run.readOwn(name);
        if (saved?.tokens) addTokens(run.usage, saved.tokens);
        return { ...saved, headCommit: previous };
    }
    leaseSignal?.throwIfAborted();
    reapStaleTirion(workspace, log);
    await resetTo({ workspace, sha: startCommit });
    const resultFile = join(workspace, ".nightshift", `${threadId}-${stepId}.json`);
    const alias = `nightshift-${randomUUID()}`;
    const result = await runTirion({ workspace, briefText, resultFile, alias, signal: leaseSignal, config, log });
    const tokens = tirionSessionTokens(result.usage.session);
    addTokens(run.usage, tokens);
    if (!result.ok) throw new Error(`Tirion did not complete successfully (${result.exitClassification ?? "no result"})`);
    leaseSignal?.throwIfAborted();
    const summary = { finalText: result.finalText, tokens };
    run.save(name, summary);
    const headCommit = await commitStep({ workspace, stepId, message }) ?? await headSha(workspace);
    return { ...summary, headCommit };
}

async function checks(run, config, step, planned) {
    const { pass, failures } = await runWorkspaceChecks(run, config, step, planned.acceptanceChecks.filter(({ type }) => type !== "review"));
    return { pass, failures };
}

async function fix(run, config, planned, built, checked) {
    if (checked.pass) return "skipped";
    const brief = `${planned.brief}\n\n## Failures to fix\n\n${checked.failures}`;
    const result = await implement(run, config, STEPS[4], built.headCommit, brief, "Fix failing Nightshift checks");
    return { ...result, ...await checks(run, config, STEPS[4], planned) };
}

async function writeRemarks(run, card, data, builder, options) {
    const { prepared, planned, built, checked, fixed } = data;
    const last = fixed === "skipped" ? checked : fixed;
    const { result, tokens } = await run.callAgent("builder", builder, {
        card, plan: planned.plan, repoDir: run.workspace,
        startCommit: prepared.startCommit, headCommit: fixed.headCommit ?? built.headCommit,
        checks: { pass: last.pass, failures: last.failures },
        tirionSummary: [built.finalText, fixed.finalText].filter(Boolean).join("\n\n"), ...options,
    });
    // H1 rewrites attempt manifests on adoption. Keep the push lease baseline with the build handoff.
    run.save("remarks", { ...result, expectedRemoteSha: prepared.expectedRemoteSha });
    run.save("tokens", {
        planner: tokenCount(planned.tokens), builder: tokenCount(tokens),
        tirion: tokenCount(built.tokens) + tokenCount(fixed.tokens),
    });
    return { outcome: "done", remarks: result.remarks, branch: prepared.branch };
}

export function create({ journal, agents = {}, config = readHarnessConfig(), provider, secretScan } = {}) {
    const { runPlanner: planner = runPlanner, runBuilder: builder = runBuilder } = agents;
    const options = { provider, limits: config.limits };
    const step = (index, fn) => jobStep(STEPS[index], config, fn);
    const prepareStep = step(0, (run, card) => prepare(run, config, card));
    const plan = step(1, (run, card) => planStep(run, card, planner, options));
    const implementStep = step(2, (run, prepared, planned) =>
        implement(run, config, STEPS[2], prepared.startCommit, planned.brief, "Implement Nightshift plan"));
    const check = step(3, (run, planned) => checks(run, config, STEPS[3], planned));
    const fixStep = step(4, (run, planned, built, checked) => fix(run, config, planned, built, checked));
    const remarks = step(5, (run, card, data) => writeRemarks(run, card, data, builder, { ...options, secretScan }));

    return entrypoint({ name: "build", journal }, async ({ card }) => {
        const prepared = await prepareStep(card);
        const planned = await plan(card);
        if (planned.failure) return { outcome: "failed", remarks: planned.failure };
        const built = await implementStep(prepared, planned);
        const checked = await check(planned);
        const fixed = await fixStep(planned, built, checked);
        return remarks(card, { prepared, planned, built, checked, fixed });
    });
}

export async function onRestart({ manifest, workspace }) {
    reapStaleTirion(workspace);
    if (manifest.startCommit) await resetTo({ workspace, sha: manifest.startCommit });
}
