import { randomUUID } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { entrypoint, getWorkflowContext } from "@future-agi/omega-core";
import { runBuilder } from "../agents/builder.js";
import { isFailedPlan, runPlanner } from "../agents/planner.js";
import { addTokens, emptyTokens } from "../lib/agent-events.js";
import { idempotencyKey } from "../lib/board-client.js";
import { isTokenLimit } from "../lib/blockers.js";
import { appEnv, readHarnessConfig } from "../lib/config.js";
import { failureKind } from "../lib/failures.js";
import { readPatches } from "../lib/git-range.js";
import { commitStep, createAskpass, ensureClone, ensureIntegrationBranch, findTrailerCommit, gitIn, headSha, prepareBranch, resetTo, trackedRemoteSha } from "../lib/git.js";
import { installDependencies } from "../lib/install-dependencies.js";
import { currentChecks, runWorkspaceChecks } from "../lib/job-checks.js";
import { jobStep, tokenCount } from "../lib/job-step.js";
import { createSecretScan } from "../lib/secret-scan.js";
import { COMMAND_LIMITS_MS, CommandTimeoutError, runShell } from "../lib/run-shell.js";
import { countFiles, endSession, sendSummaries, startSession } from "../lib/session-report.js";
import { reapStaleTirion, runTirion, TirionFailedError, tirionSessionTokens } from "../lib/tirion.js";

export const VERSION = 1;
export const STEPS = ["01-prepare-branch", "02-plan", "03-run-tirion", "04-check", "05-fix-if-needed", "06-remarks"];

const ENVIRONMENT = "## Environment\nDependencies are already installed (node_modules is present). Do not run npm install, npm ci, or any other network command; run the tests with the existing scripts.";

// The install's output goes straight to install.log as it arrives, so it is never held in memory.
export async function runLoggedInstall(command, workspace, dataDir, timeoutMs = COMMAND_LIMITS_MS.install) {
    const dir = join(workspace, ".nightshift");
    const logFile = join(dir, "install.log");
    await mkdir(dir, { recursive: true, mode: 0o2770 });
    await rm(logFile, { force: true });
    await writeFile(logFile, "", { flag: "wx", mode: 0o600 });
    const fd = openSync(logFile, "a");
    let logFailed = false;
    let result;
    try {
        result = await runShell(command, {
            cwd: workspace, env: appEnv(dataDir), timeoutMs,
            onOutput: (text) => {
                try {
                    writeSync(fd, text);
                } catch {
                    logFailed = true;
                }
            },
        });
    } finally {
        closeSync(fd);
    }
    if (result.timedOut) throw new CommandTimeoutError("Dependency install", timeoutMs, { failureKind: "transient", source: "npm" });
    if (logFailed || result.code !== 0) throw new Error("Dependency install failed; see .nightshift/install.log");
    return { pass: true };
}

async function installForBuild({ workspace, secrets }, { app: { installCmd }, dataDir }) {
    if (secrets.some((secret) => secret && installCmd?.includes(secret))) throw new Error("Install command contains a credential");
    await installDependencies(workspace, installCmd, (command, cwd) => runLoggedInstall(command, cwd, dataDir));
}

async function prepare(run, config, card) {
    const { workspace, state, threadId } = run;
    const askpass = config.githubToken ? await createAskpass({ dataDir: config.dataDir, token: config.githubToken }) : undefined;
    await ensureClone({ repoUrl: config.repoUrl, workspace, askpass });
    await ensureIntegrationBranch({ workspace, integrationBranch: config.integrationBranch, baseBranch: config.baseBranch, askpass, allowedRepo: config.repoUrl });
    const prepared = await prepareBranch({ workspace, cardId: card.id, attempt: card.attempt, integrationBranch: config.integrationBranch });
    await installForBuild(run, config);
    const expectedRemoteSha = await trackedRemoteSha(workspace, prepared.branch);
    state.writeManifest(card.id, threadId, { ...state.readManifest(card.id, threadId), startCommit: prepared.startCommit });
    return { ...prepared, expectedRemoteSha };
}

function previousAttempt(run, card) {
    if (card.attempt === 1) return undefined;
    const previous = card.attempt - 1;
    return {
        acceptanceChecks: currentChecks(run, card, previous),
        replacedChecks: run.read("build", previous, "plan")?.replacedChecks,
        fixBrief: run.read("validation", previous, "fix-brief")?.markdown,
        findings: run.read("validation", previous, "findings"),
    };
}

const MAX_PLANS = 3;

// A plan that is malformed, cut off or out of tokens is made again from scratch, so one bad answer does not stop the card.
// Every other error is thrown at once. run.usage counts the tokens of every plan.
async function planCard(run, planner, input) {
    for (let count = 1; ; count++) {
        try {
            return await run.callAgent("planner", planner, input);
        } catch (error) {
            if (count === MAX_PLANS || !isFailedPlan(error)) throw error;
            run.log.warn("recovery", { details: { reason: "failed_plan", plan: count, error: run.errorText(error) } });
        }
    }
}

// When the Planner says on a retry that the frozen checks can't pass, it plans once more as on attempt 1, with new checks that
// go through the same validation. This happens once: checks that were already replaced stay, and the card asks a person.
// replacedChecks is the attempt that wrote the new checks.
async function planWithChecks(run, card, planner, options) {
    const { replacedChecks, ...previous } = previousAttempt(run, card) ?? {};
    const input = { card, repoDir: run.workspace, ...options };
    const retry = card.attempt > 1;
    const { result } = await planCard(run, planner, { ...input, attempt: card.attempt, previous: retry ? previous : undefined });
    const { needsHuman } = result.plan;
    if (!needsHuman.value || !retry || replacedChecks || previous.acceptanceChecks.length === 0) {
        return { result, acceptanceChecks: retry ? previous.acceptanceChecks : result.acceptanceChecks, replacedChecks };
    }
    const { acceptanceChecks: impossibleChecks, ...context } = previous;
    run.log.warn("recovery", { details: { reason: "impossible_checks", error: needsHuman.reason } });
    const { result: fresh } = await planCard(run, planner, { ...input, attempt: 1, previous: { ...context, impossibleChecks, reason: needsHuman.reason } });
    return { result: fresh, acceptanceChecks: fresh.acceptanceChecks, replacedChecks: card.attempt };
}

async function reportReplacedChecks(run, card, checks) {
    const kind = "checks_replaced";
    const key = idempotencyKey({ card, threadId: run.threadId, step: STEPS[1], kind });
    await run.board.event(card.id, run.leaseEpoch, {
        kind, summary: "The checks could not pass, so the Planner wrote new ones", details: { acceptance_checks: checks },
        actor: "harness", idempotency_key: key,
    });
}

// No check says anything about these rules, so the card and the log name them: a green check result must not hide them.
async function reportUncheckedRules(run, card, rules) {
    const details = { rules: rules.map(({ rule, reason }) => ({ rule: run.clean(rule), reason: run.clean(reason) })) };
    run.log.warn("recovery", { details: { reason: "rules_without_check", ...details } });
    const kind = "rules_without_check";
    const names = details.rules.map(({ rule }) => rule).join("; ");
    await run.board.event(card.id, run.leaseEpoch, {
        kind, summary: `Not checked in the running app, only by unit tests: ${names}`, details,
        actor: "harness", idempotency_key: idempotencyKey({ card, threadId: run.threadId, step: STEPS[1], kind }),
    });
}

async function reportPlan(run, card, planned) {
    if (card.attempt === 1) {
        const key = idempotencyKey({ card, threadId: run.threadId, step: STEPS[1], kind: "acceptance_checks" });
        await run.board.saveAcceptanceChecks(card.id, run.leaseEpoch, planned.acceptanceChecks, key);
    } else if (planned.replacedChecks === card.attempt) {
        await reportReplacedChecks(run, card, planned.acceptanceChecks);
    }
    if (planned.plan.uncheckedRules?.length > 0) await reportUncheckedRules(run, card, planned.plan.uncheckedRules);
}

async function planStep(run, card, planner, options) {
    let planned = run.readOwn("plan");
    if (planned === null) {
        try {
            const { result, acceptanceChecks, replacedChecks } = await planWithChecks(run, card, planner, options);
            if (result.plan.needsHuman.value) return { failure: result.plan.needsHuman.reason || "Planner needs human input", code: "question" };
            planned = {
                ...result, acceptanceChecks, plan: { ...result.plan, acceptanceChecks }, tokens: { ...run.usage },
                ...(replacedChecks && { replacedChecks }),
            };
        } catch (error) {
            // A provider outage or usage limit is for the step to wait out or retry, not a failed plan.
            if (failureKind(error) !== null) throw error;
            return { failure: run.errorText(error), code: isTokenLimit(error) ? "token_limit" : "other" };
        }
        run.save("plan", planned);
    } else {
        addTokens(run.usage, planned.tokens);
    }
    await reportPlan(run, card, planned);
    return planned;
}

// One Tirion run from a clean reset, with a new alias so that it is a new session. A run that completes is saved and
// committed inside its session, and the tokens of the runs before it are added to its own.
async function tirionAttempt(run, config, step, earlier) {
    const { workspace, threadId, leaseSignal, log } = run;
    leaseSignal?.throwIfAborted();
    reapStaleTirion(workspace, log);
    await resetTo({ workspace, sha: step.startCommit });
    // Prepare may have been replayed, and the reset can change the lockfile.
    await installForBuild(run, config);
    leaseSignal?.throwIfAborted();
    const resultFile = join(workspace, ".nightshift", `${threadId}-${step.stepId}.json`);
    const session = await startSession(run, {
        alias: `nightshift-${randomUUID()}`, purpose: step.stepId === STEPS[4] ? "fix" : "write", model: run.clean(config.tirion.model),
    });
    const outcome = {};
    try {
        outcome.tirion = await runTirion({
            workspace, briefText: `${step.briefText}\n\n${ENVIRONMENT}`, resultFile, alias: session.session_id, signal: leaseSignal, config, log,
            card: run.card, project: run.project, job: run.job, attempt: run.attempt, step: step.stepId,
        });
        const tokens = tirionSessionTokens(outcome.tirion.usage.session);
        addTokens(run.usage, tokens);
        if (!outcome.tirion.ok) {
            outcome.failure = { failureKind: outcome.tirion.failure?.kind };
            return { tirion: outcome.tirion, tokens };
        }
        leaseSignal?.throwIfAborted();
        const summary = { finalText: outcome.tirion.finalText, tokens: sumTokens(earlier, tokens), session };
        run.save(step.name, summary);
        const stepCommit = await commitStep({ workspace, stepId: step.stepId, message: step.message });
        if (stepCommit) outcome.filesChanged = await countFiles(workspace, stepCommit);
        return { tirion: outcome.tirion, tokens, summary: { ...summary, headCommit: stepCommit ?? await headSha(workspace) } };
    } finally {
        await endSession(run, session, { ...outcome, aborted: getWorkflowContext()?.signal?.aborted });
    }
}

// Both runs of an incomplete Tirion step count, in the log and in the step's summary.
function sumTokens(first, second) {
    const total = emptyTokens();
    addTokens(total, first);
    addTokens(total, second);
    return total;
}

async function implement(run, config, stepId, startCommit, briefText, message) {
    const { workspace, leaseSignal, log } = run;
    const name = `tirion-${stepId}`;
    const previous = await findTrailerCommit({ workspace, startCommit, stepId });
    if (previous) {
        const saved = run.readOwn(name);
        if (saved?.tokens) addTokens(run.usage, saved.tokens);
        return { ...saved, headCommit: previous };
    }
    const step = { stepId, name, startCommit, briefText, message };
    let attempt = await tirionAttempt(run, config, step, emptyTokens());
    // Tirion can stop before its work is done. One more run from a clean reset usually finishes it.
    // A run that hit a limit or an outage is not tried again at once: the same limit or outage would stop it again.
    if (attempt.tirion.exitClassification === "incomplete" && !attempt.tirion.failure && !leaseSignal?.aborted) {
        log.warn("recovery", { details: { reason: "tirion_incomplete" } });
        attempt = await tirionAttempt(run, config, step, attempt.tokens);
    }
    if (!attempt.summary) {
        const { failure, exitClassification } = attempt.tirion;
        throw new TirionFailedError(`Tirion did not complete successfully (${exitClassification ?? "no result"})`, {
            failureKind: failure?.kind ?? null, waitCode: failure?.code ?? null, step: stepId,
        });
    }
    return attempt.summary;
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

// The commits a push could publish: the card's last pushed commit while it is still an ancestor of head, else the point
// where the card branch left the integration branch. Commits that an earlier attempt left on the branch are included.
async function publishedBase(workspace, { expectedRemoteSha }, head, integrationBranch) {
    if (expectedRemoteSha && await mergeBase(workspace, expectedRemoteSha, head) === expectedRemoteSha) return expectedRemoteSha;
    return mergeBase(workspace, head, `refs/remotes/origin/${integrationBranch}`);
}

async function mergeBase(workspace, one, other) {
    return (await gitIn(workspace, ["merge-base", one, other])).trim();
}

async function scanPublished(run, { integrationBranch }, prepared, head, secretScan) {
    const base = await publishedBase(run.workspace, prepared, head, integrationBranch);
    const findings = (secretScan ?? createSecretScan(run.secrets))(await readPatches(run.workspace, base, head));
    return { base, findings };
}

const LISTED_FINDINGS = 5;

function blockedRemarks(blocking) {
    const listed = blocking.slice(0, LISTED_FINDINGS).map(({ rule, file, line }) => `${rule} in ${file}:${line}`);
    const more = blocking.length > LISTED_FINDINGS ? ` and ${blocking.length - LISTED_FINDINGS} more` : "";
    return `Possible secret in the change: ${listed.join(", ")}${more}. Nothing was pushed and the change was removed from the branch.`;
}

async function writeRemarks(run, card, data, { builder, builderOptions, config, secretScan }) {
    const { prepared, planned, built, checked, fixed } = data;
    const last = fixed === "skipped" ? checked : fixed;
    const headCommit = fixed.headCommit ?? built.headCommit;
    const { base, findings } = await scanPublished(run, config, prepared, headCommit, secretScan);
    const blocking = findings.filter(({ block }) => block);
    if (blocking.length) {
        // Also drop the commits, so that a retry does not build on top of the secret.
        await resetTo({ workspace: run.workspace, sha: base });
        return { outcome: "failed", remarks: blockedRemarks(blocking), blocker: { code: "security_review", step: STEPS[5] } };
    }
    await sendSummaries(run, [built, fixed]);
    const { result, tokens } = await run.callAgent("builder", builder, {
        card, plan: planned.plan, repoDir: run.workspace,
        startCommit: prepared.startCommit, headCommit,
        checks: { pass: last.pass, failures: last.failures },
        tirionSummary: [built.finalText, fixed.finalText].filter(Boolean).join("\n\n"), ...builderOptions,
        secretScan: () => findings,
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
    const plannerOptions = { provider, limits: config.buildLimits };
    const builderOptions = { provider, limits: config.buildLimits };
    const step = (index, fn) => jobStep(STEPS[index], config, fn);
    const prepareStep = step(0, (run, card) => prepare(run, config, card));
    const plan = step(1, (run, card) => planStep(run, card, planner, plannerOptions));
    const implementStep = step(2, (run, prepared, planned) =>
        implement(run, config, STEPS[2], prepared.startCommit, planned.brief, "Implement Nightshift plan"));
    const check = step(3, (run, planned) => checks(run, config, STEPS[3], planned));
    const fixStep = step(4, (run, planned, built, checked) => fix(run, config, planned, built, checked));
    const remarks = step(5, (run, card, data) => writeRemarks(run, card, data, { builder, builderOptions, config, secretScan }));

    return entrypoint({ name: "build", journal }, async ({ card }) => {
        const prepared = await prepareStep(card);
        const planned = await plan(card);
        if (planned.failure) return { outcome: "failed", remarks: planned.failure, blocker: { code: planned.code, step: STEPS[1] } };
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
