import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadJobs } from "./jobs/index.js";
import { blockerFor, cleanBlocker } from "./lib/blockers.js";
import { createBoardClient, idempotencyKey, LeaseLostError } from "./lib/board-client.js";
import { createStatusReporter } from "./lib/board-status.js";
import { environmentSecrets, readHarnessConfig, safeError, safeText } from "./lib/config.js";
import { createDiskGuard, freeBytes } from "./lib/disk-space.js";
import { failureKind } from "./lib/failures.js";
import { createGateReporter } from "./lib/gate-report.js";
import { clearStaleLocks } from "./lib/git.js";
import { createHealthCheck, monitorHealth } from "./lib/health.js";
import { readModelConfig } from "./lib/model.js";
import { assertProjectRepo, ProjectMismatchError, readProjects, UnknownProjectError } from "./lib/projects.js";
import { runContext, withRunContext } from "./lib/run-context.js";
import { createRunLog, harnessSha, lastLogTime, runLogFile } from "./lib/run-log.js";
import { createState, stepsFingerprint } from "./lib/state.js";
import { reapStaleTirion, UnstoppableProcessError } from "./lib/tirion.js";
import { createUsageCheck } from "./lib/usage-limit.js";
import { createWaits, waitBody } from "./lib/wait-state.js";
import { cardStopped, cleanWorkspace, clearMovedModules, sweepWorkspaces } from "./lib/workspace-cleanup.js";

const finalOutcomes = ["done", "red", "failed"];

const missingJob = {
    VERSION: "unregistered", STEPS: [],
    create() { throw new Error("No job registered for this claim"); },
};

function snapshot({ task, lease, project, module }, clock) {
    return {
        card: task.id, job: lease.job, attempt: task.attempt, threadId: `${lease.job}-${task.attempt}`,
        leaseEpoch: lease.epoch_id, holder: lease.holder, pid: process.pid, startedAt: new Date(clock.now()).toISOString(),
        task, lease, registering: true,
        project: project?.id ?? null, projectRepo: project?.repo ?? null, module: module ?? null,
    };
}

// The projects one claim may take: undefined claims nothing, null is the plain claim of a harness without a projects file.
function claimScope({ all, failed }, ids, isHeld) {
    if (!all) return undefined;
    if (ids === null) return null;
    const open = ids.filter((id) => !failed.includes(id) && !isHeld(id));
    return open.length ? open : undefined;
}

function newRun({ current, board, state, log, shutdown, secrets }) {
    const { card, job, attempt, threadId, leaseEpoch, project } = current;
    const hold = new AbortController();
    const lease = new AbortController();
    const fields = { card, job, attempt, project };
    return {
        ctx: {
            ...fields, threadId, leaseEpoch, leaseSignal: lease.signal, holdSignal: hold.signal,
            log, board, state, secrets: [...secrets, leaseEpoch], task: current.task, stepAttempts: new Map(),
        },
        current, fields, signal: AbortSignal.any([hold.signal, lease.signal, shutdown]),
        observe({ hold_requested }) {
            if (!hold_requested || hold.signal.aborted) return;
            log.info("hold_requested", fields);
            hold.abort("hold");
        },
        loseLease() {
            if (lease.signal.aborted) return;
            log.warn("lease_lost", fields);
            lease.abort("lease_lost");
        },
    };
}

const ALIVE_MS = 5_000;

// Saves the time every few seconds. The run log is silent while a long step works, so after a kill or a power cut its last
// line says nothing about when the harness stopped.
function startAliveClock({ state, timers, clock }) {
    const save = () => {
        try {
            state.writeAlive(new Date(clock.now()).toISOString());
        } catch {
            // A full disk must not stop the harness. The next start then uses an older time.
        }
    };
    save();
    const timer = timers.setInterval(save, ALIVE_MS);
    return () => timers.clearInterval(timer);
}

function heartbeatMonitor(run, { intervals, timers, clock, waits }) {
    const { ctx } = run;
    let closed = false;
    let busy = false;
    let lastGood = clock.now();
    let grace;

    function armGrace(ms) {
        timers.clearTimeout(grace);
        grace = timers.setTimeout(() => {
            const remaining = intervals.leaseGraceMs - (clock.now() - lastGood);
            if (remaining > 0) armGrace(remaining);
            else run.loseLease();
        }, ms);
    }

    async function beat() {
        if (busy || closed || ctx.leaseSignal.aborted) return;
        busy = true;
        try {
            const status = await ctx.board.heartbeat(ctx.card, ctx.leaseEpoch);
            if (closed || ctx.leaseSignal.aborted) return;
            lastGood = clock.now();
            armGrace(intervals.leaseGraceMs);
            run.observe(status);
            // A heartbeat never waits for the status calls. A failed refresh is retried by the next claim cycle.
            waits.refresh().catch(() => {});
        } catch (error) {
            if (!closed && error instanceof LeaseLostError) run.loseLease();
        } finally {
            busy = false;
        }
    }

    armGrace(intervals.leaseGraceMs);
    const timer = timers.setInterval(() => void beat(), intervals.heartbeatMs);
    return () => {
        closed = true;
        timers.clearInterval(timer);
        timers.clearTimeout(grace);
    };
}

function restartSlots(state, card, base) {
    let latest = base;
    for (let index = 1; ; index++) {
        const next = `${base}.r${index}`;
        if (!state.readManifest(card, next)) return { latest, next };
        latest = next;
    }
}

async function workspaceCommit(workspace) {
    if (!existsSync(join(workspace, ".git"))) return null;
    const sha = await harnessSha(workspace);
    return sha === "unknown" ? null : sha;
}

async function hasCompletedSteps({ state, card, job }, threadId, steps) {
    if (steps.length === 0) return false;
    const records = await state.journalFor(card).list({ taskId: job, epochId: threadId, stepKind: "activity" });
    const completed = new Set(records.filter(({ status }) => status === "succeeded").map(({ stepId }) => stepId));
    // Each job step is called once at the top level, so nested activities cannot count as completed steps.
    return steps.every((step) => completed.has(JSON.stringify([step, 0])));
}

async function prepareThread(run, job) {
    const { current, ctx, fields } = run;
    const { state, card, log, workspace } = ctx;
    const steps = stepsFingerprint(job.STEPS);
    const base = `${ctx.job}-${ctx.attempt}`;
    const { latest, next } = restartSlots(state, card, base);
    let thread = current.registering ? latest : current.threadId;
    let prior = state.readManifest(card, thread);
    const posted = current.registering && prior?.resultPosted;
    const restart = prior && !posted && (prior.jobVersion !== job.VERSION || prior.stepsFingerprint !== steps);
    if (restart) {
        await job.onRestart?.({ manifest: prior, workspace });
        log.info("recovery", { ...fields, details: { reason: "version_mismatch", threadId: next } });
    } else if (current.registering && prior && (posted || await hasCompletedSteps(ctx, thread, job.STEPS))) {
        thread = next;
        prior = null;
    }
    const startCommit = prior?.startCommit ?? current.startCommit ?? await workspaceCommit(workspace);
    const increment = Number(current.registering || !prior);
    const invocations = restart ? 1 : current.invocation ?? ((prior?.invocations ?? 0) + increment);
    const gitSha = (restart ? log.sha : prior?.gitSha ?? log.sha) ?? "unknown";
    const manifest = { jobVersion: job.VERSION, stepsFingerprint: steps, startCommit, gitSha, invocations };
    ctx.threadId = restart ? next : thread;
    Object.assign(current, { threadId: ctx.threadId, startCommit, invocation: invocations });
    const fresh = current.registering;
    delete current.registering;
    state.writeCurrent(current);
    state.writeManifest(card, ctx.threadId, manifest);
    if (fresh && prior && !restart) log.info("resumed", fields);
    return manifest;
}

function logReplays(run, records) {
    const { ctx, fields } = run;
    for (const record of records) {
        if (record.stepKind !== "activity") continue;
        // Omega 1.4.2 stores [name, callIndex] as JSON, with slash-separated keys for nested steps.
        const parts = [...record.stepId.matchAll(/\["(?:[^"\\]|\\.)*",\d+\]/gu)];
        if (!parts.length) continue;
        const [step] = JSON.parse(parts.at(-1)[0]);
        ctx.stepAttempts.set(step, (ctx.stepAttempts.get(step) ?? 0) + 1);
        if (record.status === "succeeded") ctx.log.info("step_replayed", { ...fields, step });
    }
}

// The job's card carries only the board module's title, goal and acceptance criteria, not its sibling tasks.
function cardFor({ task, module }, ctx) {
    const card = task ?? { id: ctx.card, attempt: ctx.attempt };
    if (!module) return card;
    const { title, goal, acceptance_criteria: criteria } = module;
    return { ...card, module: { title, goal, acceptance_criteria: criteria } };
}

const REFUSED_HOLD_MS = 30 * 60_000;

// A project whose repo secret Sonar refuses would stop every one of its cards, each after a full build. So it takes no new
// card for half an hour. Then one card tries again, because the harness can't see a new secret. A restart forgets the hold.
function createRefusals({ clock, log }) {
    const until = new Map();
    return {
        holds: (project) => (until.get(project) ?? 0) > clock.now(),
        note({ project }, { blocker }) {
            if (!project || blocker?.code !== "credentials" || blocker.step !== "04-wait-analysis") return;
            until.set(project, clock.now() + REFUSED_HOLD_MS);
            log.warn("recovery", { project, details: { reason: "project_held", until: new Date(until.get(project)).toISOString() } });
        },
    };
}

const GATE_VERDICTS = new Set(["passed", "failed"]);

// A failed card always says why it stopped. A red card says whether Sonar's gate passed, when Sonar reported.
function resultExtras({ outcome, blocker, gate }, remarks, secrets) {
    if (outcome === "failed") return { blocker: cleanBlocker(blocker, remarks, secrets) };
    return outcome === "red" && GATE_VERDICTS.has(gate) ? { gate } : {};
}

async function invokeJob(run, job, config) {
    const { ctx, current, signal } = run;
    signal.throwIfAborted();
    const journal = ctx.state.journalFor(ctx.card);
    const workflow = job.create({ journal, config });
    const records = await journal.list({ taskId: ctx.job, epochId: ctx.threadId });
    logReplays(run, records);
    const lease = current.lease ?? { task_id: ctx.card, job: ctx.job, epoch_id: ctx.leaseEpoch, holder: current.holder };
    const input = { card: cardFor(current, ctx), lease, threadId: ctx.threadId, module: current.module ?? null };
    const result = await workflow.invoke(input, { threadId: ctx.threadId, signal });
    if (!finalOutcomes.includes(result?.outcome)) throw new Error("Invalid job outcome");
    const { outcome, remarks, branch, pr_url, pr_number, blocker, gate } = result;
    const clean = (text) => typeof text === "string" ? safeText(text, ctx.secrets) : undefined;
    const message = outcome === "failed" ? safeError(remarks || "Job failed without a reason", ctx.secrets) : clean(remarks);
    return {
        outcome, remarks: message, branch: clean(branch), pr_url: clean(pr_url), pr_number,
        ...resultExtras({ outcome, blocker, gate }, message, ctx.secrets),
    };
}

// A card that starts or resumes owns its workspace, so a run killed midway can leave Tirion or a Git lock behind.
async function clearLeftovers({ ctx, fields }) {
    const { workspace, log } = ctx;
    reapStaleTirion(workspace, log);
    const locks = await clearStaleLocks(workspace);
    if (locks > 0) log.warn("recovery", { ...fields, details: { reason: "stale_git_lock", count: locks } });
}

async function jobResult(run, job, config, settings) {
    try {
        return await invokeJob(run, job, config);
    } catch (error) {
        if (error instanceof LeaseLostError) run.loseLease();
        // The live Tirion is not a card result: the restart clears it, and the next start adopts the card.
        if (error instanceof UnstoppableProcessError) throw error;
        if (run.signal.reason === "hold") return { outcome: "paused" };
        return failureResult(run, error, settings);
    }
}

// A failure that another try may outlast waits instead of failing the card. Not during a shutdown or after a lost lease.
async function failureResult(run, error, settings) {
    const { ctx } = run;
    const remarks = safeError(error, ctx.secrets);
    if (failureKind(error) === null || settings.shutdown.aborted || ctx.leaseSignal.aborted) return failedResult(run, error, remarks);
    const wait = await settings.waits.plan(error, ctx.card);
    if (wait) return { outcome: "waiting", remarks, wait };
    return failedResult(run, error, `Kept failing with a connection error, although every service answers: ${remarks}`);
}

// Every failed result carries its blocker, built from the error and from the remarks of that same result.
function failedResult(run, error, remarks) {
    return { outcome: "failed", remarks, blocker: cleanBlocker(blockerFor(error), remarks, run.ctx.secrets) };
}

function finish(run, outcome) {
    const { ctx, fields } = run;
    ctx.state.clearCurrent();
    if (outcome === "paused") ctx.log.info("paused", fields);
    ctx.log.info("card_moved", { ...fields, details: { outcome } });
}

async function runCard(run, job, settings, holdStatus) {
    const { ctx, fields } = run;
    const stopBeating = heartbeatMonitor(run, settings);
    let body;
    try {
        if (holdStatus) run.observe(holdStatus);
        else ctx.log.info("claim", fields);
        body = await prepareResult(run, job, settings);
    } finally {
        // The result POST checks the lease epoch and may release the lease before its acknowledgment arrives.
        stopBeating();
    }
    await reportResult(run, body, settings);
}

const unknownProjectSentence = (id) =>
    `This card's project "${id}" is not set up on the harness. Add it to projects.json, then run the card again.`;
const mismatchSentence = (id) =>
    `The board and the harness disagree about the repo of project "${id}". Fix the project's repo, then run the card again.`;

function repoSetup(sentence, secrets) {
    const remarks = safeText(sentence, secrets);
    return { outcome: "failed", remarks, blocker: { code: "repo_setup", detail: remarks } };
}

// Runs before any workspace or git work, so a card can never run in another project's repo.
function resolveProject(projects, current, secrets) {
    try {
        const config = projects.configFor(current.project, current.projectRepo);
        assertProjectRepo(config, current.projectRepo);
        return { config };
    } catch (error) {
        if (error instanceof UnknownProjectError) return { blocked: repoSetup(unknownProjectSentence(current.project), secrets) };
        if (error instanceof ProjectMismatchError) return { blocked: repoSetup(mismatchSentence(current.project), secrets) };
        throw error;
    }
}

// A blocked result is keyed by the claim's start, so a later claim of the same attempt is not a replay of it.
function resultBody(ctx, current, { wait, ...result }, step = `result-${current.invocation ?? 0}`) {
    const key = idempotencyKey({ card: ctx.card, threadId: ctx.threadId, step, kind: result.outcome });
    return { ...result, ...(wait && { wait: waitBody(wait) }), job: ctx.job, idempotency_key: key };
}

// A leftover that cannot be cleared must not repeat for ever: the job runs, and its own steps decide what happens.
async function clearLeftoversOrLog(run) {
    try {
        await clearLeftovers(run);
        await clearMovedModules(run.ctx.workspace);
    } catch (error) {
        if (error instanceof UnstoppableProcessError) throw error;
        run.ctx.log.warn("recovery", { ...run.fields, details: { reason: "leftovers_not_cleared", error: safeError(error, run.ctx.secrets) } });
    }
}

async function prepareResult(run, job, settings) {
    const { ctx, current } = run;
    if (current.pendingResult) return current.pendingResult;
    const project = resolveProject(settings.projects, current, ctx.secrets);
    if (project.blocked) return resultBody(ctx, current, project.blocked, `blocked-${current.startedAt}`);
    ctx.workspace = ctx.state.workspaceFor(ctx.card);
    await clearLeftoversOrLog(run);
    await prepareThread(run, job);
    const result = await jobResult(run, job, project.config, settings);
    // The wait is kept with the result, so a replay after a crash starts the same wait.
    if (result.wait) current.pendingWait = result.wait;
    return resultBody(ctx, current, result);
}

async function cleanStoppedWorkspace(run, body, saved, { dataDir }) {
    const { ctx } = run;
    const to = saved?.details?.to;
    if (!cardStopped({ job: body.job, outcome: body.outcome, to, held: ctx.holdSignal.aborted })) return;
    await cleanWorkspace({ card: ctx.card, project: ctx.project, dataDir, reason: "card_stopped", log: ctx.log, secrets: ctx.secrets });
}

// The gates are read in the background, so the next card starts at once. A failure here is a warning, not a card's failure.
function reportGates({ log, project, secrets }, { gates, projects }) {
    try {
        void gates.report(projects.configFor(project));
    } catch (error) {
        log.warn("recovery", { project, details: { reason: "gate_report_failed", error: safeError(error, secrets) } });
    }
}

async function reportResult(run, body, settings) {
    const { ctx, current } = run;
    if (ctx.leaseSignal.aborted) return finish(run, "lease_lost");
    if (settings.shutdown.aborted) return;
    // Keep the exact result across a lost response or a crash during the POST.
    current.pendingResult = body;
    ctx.state.writeCurrent(current);
    let saved;
    try {
        saved = await ctx.board.result(ctx.card, ctx.leaseEpoch, body);
    } catch (error) {
        if (!(error instanceof LeaseLostError)) throw error;
        run.loseLease();
        return finish(run, "lease_lost");
    }
    if (finalOutcomes.includes(body.outcome)) {
        const manifest = ctx.state.readManifest(ctx.card, ctx.threadId);
        ctx.state.writeManifest(ctx.card, ctx.threadId, { ...manifest, resultPosted: true });
    }
    // A waiting card is not finished: its workspace stays, and its finished steps replay on the next claim.
    if (body.outcome === "waiting") {
        await settings.waits.begin(current.pendingWait, run.fields, body.remarks);
    } else {
        settings.waits.settle();
        settings.refusals.note(ctx, body);
        if (body.job === "ship" && body.outcome === "done") reportGates(ctx, settings);
        // Before finish(): a crash here leaves pendingResult, so the next claim replays the result and finishes the clean-up.
        await cleanStoppedWorkspace(run, body, saved, settings);
    }
    finish(run, body.outcome);
}

function waitForClaim(ms, timers, signal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => {
            timers.clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
        };
        const timer = timers.setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
    });
}

export function createDispatcher({
    config, board, jobs, state, log, clock = Date, timers = globalThis, projects = readProjects(config),
    checkHealth = createHealthCheck(config, { projects }), usage = createUsageCheck({ apiKey: readModelConfig().apiKey, timers }),
    measureDisk = freeBytes, gateOptions = {},
}) {
    const { holder, intervals } = config;
    const shutdownController = new AbortController();
    const shutdown = shutdownController.signal;
    const secrets = [config.token, ...environmentSecrets()];
    const refusals = createRefusals({ clock, log });
    const gates = createGateReporter({ board, log, shutdown, secrets, ...gateOptions });
    let idleSince;
    let active;
    let lifetime;
    let stopReason;
    let claimable = { all: true, failed: [] };
    const healthy = () => claimable.all && claimable.failed.length === 0;
    const status = createStatusReporter({ board, log, secrets });
    const waits = createWaits({ state, board, status, log, clock, usage, healthy });
    const settings = { clock, timers, intervals, shutdown, dataDir: config.dataDir, projects, waits, gates, refusals };
    let swept = false;
    // A disk change ends the health monitor's wait, so the board hears of it at once.
    let wake = new AbortController();
    const disk = createDiskGuard({
        dir: config.dataDir, log, measure: measureDisk, onChange() { wake.abort(); wake = new AbortController(); },
    });
    const healthWait = (ms) => waitForClaim(ms, timers, AbortSignal.any([shutdown, wake.signal]));
    const diskFailures = async () => (await disk.isLow() ? [{ service: "disk", status: "low_space" }] : []);
    const healthCheck = async (signal) => [...await checkHealth(signal), ...await diskFailures()];

    async function adopt(run) {
        const { fields, ctx } = run;
        let beat;
        try {
            beat = await board.heartbeat(ctx.card, ctx.leaseEpoch);
        } catch (error) {
            if (!(error instanceof LeaseLostError)) throw error;
            // A committed result releases its lease, but the board still accepts its idempotent replay.
            if (run.current.pendingResult) {
                await reportResult(run, run.current.pendingResult, settings);
                return true;
            }
            run.loseLease();
            finish(run, "lease_lost");
            return false;
        }
        if (shutdown.aborted) return true;
        log.info("recovery", { ...fields, details: { threadId: ctx.threadId } });
        run.current.pid = process.pid;
        state.writeCurrent(run.current);
        await runCard(run, jobs[ctx.job] ?? missingJob, settings, beat);
        return true;
    }

    function trackIdle() {
        const now = clock.now();
        idleSince ??= now;
        if (now - idleSince < intervals.idleLogMs) return;
        log.info("idle");
        idleSince = now;
    }

    async function sweepFinished(reason) {
        try {
            const cards = await board.tasks(shutdown);
            await sweepWorkspaces({
                cards, dataDir: config.dataDir, current: state.readCurrent()?.card, signal: shutdown, log, secrets, reason,
            });
        } catch (error) {
            log.warn("workspace_cleanup", { details: { reason, error: safeError(error, secrets) } });
        }
    }

    async function sweepStartup() {
        if (shutdown.aborted) return;
        await sweepFinished("startup_sweep");
    }

    // A short disk takes no card. The finished workspaces are swept once per shortage, then the disk is checked again.
    async function diskHasRoom() {
        if (!await disk.isLow()) {
            swept = false;
            return true;
        }
        if (swept) return false;
        swept = true;
        await sweepFinished("disk_sweep");
        return !await disk.isLow();
    }

    async function cycle() {
        if (shutdown.aborted) return;
        const open = state.readCurrent();
        const wrap = (current) => newRun({ current, board, state, log, shutdown, secrets });
        if (open) {
            idleSince = undefined;
            const run = wrap(open);
            if (await withRunContext(run.ctx, () => adopt(run))) return;
        }
        if (shutdown.aborted) return;
        await waits.refresh();
        if (await waits.holds()) return;
        const scope = claimScope(claimable, projects.ids, refusals.holds);
        if (scope === undefined) return;
        if (!await diskHasRoom()) return;
        const claimed = await board.claim(holder, scope);
        if (!claimed) return trackIdle();
        idleSince = undefined;
        const current = snapshot(claimed, clock);
        state.writeCurrent(current);
        if (shutdown.aborted) return;
        const run = wrap(current);
        await withRunContext(run.ctx, () => runCard(run, jobs[current.job] ?? missingJob, settings));
    }

    function runOnce() {
        active ??= cycle().finally(() => { active = undefined; });
        return active;
    }

    const wait = (ms) => waitForClaim(ms, timers, shutdown);

    async function claimLoop() {
        while (!shutdown.aborted) {
            try {
                await runOnce();
            } catch (error) {
                // Stop claiming: the live Tirion stays until the harness restarts, and start() rejects.
                if (error instanceof UnstoppableProcessError) {
                    log.error("recovery", { details: { reason: "tirion_unstoppable" } });
                    throw error;
                }
                log.warn("recovery", { details: { reason: "cycle_failed", error: safeError(error, secrets) } });
            }
            await wait(intervals.claimMs);
        }
    }

    async function loop() {
        state.acquireLock();
        let stopAliveClock;
        try {
            // Read before this start writes anything: the later of the two is when the run before it ended.
            const since = [lastLogTime(runLogFile(config.dataDir)), state.readAlive()].filter(Boolean).sort((a, b) => a.localeCompare(b)).at(-1);
            stopAliveClock = startAliveClock({ state, timers, clock });
            log.info("harness_start", { details: { holder, sha: log.sha ?? "unknown" } });
            claimable = { all: false, failed: [] };
            await waits.announce(since);
            await sweepStartup();
            const health = monitorHealth({
                check: healthCheck, report: board.health, log, intervalMs: intervals.healthMs, wait: healthWait, signal: shutdown,
                setHealthy: (next) => { claimable = next; },
            }).catch((error) => { if (!shutdown.aborted) throw error; });
            const claims = claimLoop();
            try {
                await Promise.all([health, claims]);
            } finally {
                shutdownController.abort("shutdown");
                await Promise.allSettled([health, claims, gates.settled()]);
            }
        } finally {
            stopAliveClock?.();
            try {
                log.info("shutdown", { details: { reason: stopReason ?? "shutdown" } });
            } finally {
                state.releaseLock();
            }
        }
    }

    return {
        start() { lifetime ??= loop(); return lifetime; },
        runOnce,
        stop(reason = "shutdown") {
            if (!shutdown.aborted) {
                stopReason = reason;
                shutdownController.abort("shutdown");
            }
            return lifetime ?? active ?? Promise.resolve();
        },
    };
}

export function createMirror() {
    return (entry) => {
        let ctx;
        try {
            ctx = runContext();
        } catch {
            // The run log can also be written outside an active run.
            return;
        }
        const { card, threadId, leaseEpoch, board } = ctx;
        const { event, details } = entry;
        const step = entry.step ?? "-";
        const counts = ctx.mirrorCounts ??= new Map();
        const key = `${threadId}:${step}:${event}`;
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return board.event(card, leaseEpoch, {
            kind: event, summary: entry.step ? `${event}: ${entry.step}` : event,
            idempotency_key: idempotencyKey({ card, threadId, step, kind: `${event}:${count}` }),
            actor: "harness", details,
        });
    };
}

async function main() {
    const config = readHarnessConfig();
    const jobs = await loadJobs(process.env.NIGHTSHIFT_JOBS_MODULE);
    const sha = await harnessSha(fileURLToPath(new URL(".", import.meta.url)));
    const state = createState(config.dataDir);
    const log = createRunLog({
        file: runLogFile(config.dataDir), sha, secrets: [config.token], mirror: createMirror(),
    });
    const board = createBoardClient({ ...config, retryDelaysMs: config.intervals.retryDelaysMs, log });
    const dispatcher = createDispatcher({ config, board, jobs, state, log });
    let stopping = false;
    const onSignal = () => {
        stopping = true;
        void dispatcher.stop("shutdown").catch(() => { /* main awaits the same lifetime. */ });
    };
    process.on("SIGTERM", onSignal);
    process.on("SIGINT", onSignal);
    try {
        await dispatcher.start();
    } finally {
        process.off("SIGTERM", onSignal);
        process.off("SIGINT", onSignal);
    }
    if (stopping) process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main();
    } catch (error) {
        console.error(safeError(error, environmentSecrets()));
        // An unstoppable Tirion keeps child handles open, so do not wait for the event loop to drain.
        if (error instanceof UnstoppableProcessError) process.exit(1);
        process.exitCode = 1;
    }
}
