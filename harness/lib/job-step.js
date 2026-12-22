import { performance } from "node:perf_hooks";
import { task } from "@future-agi/omega-core";
import { createArtifacts } from "./artifacts.js";
import { addTokens, agentEventLogger, emptyTokens } from "./agent-events.js";
import { environmentSecrets, safeError, safeText } from "./config.js";
import { runContext } from "./run-context.js";

function scrub(value, secrets) {
    if (typeof value === "string") return safeText(value, secrets);
    if (Array.isArray(value)) return value.map((item) => scrub(item, secrets));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [safeText(key, secrets), scrub(item, secrets)]));
}

function scopedLog(log, fields, clean) {
    return Object.fromEntries(["info", "warn", "error"].map((level) => [level, (event, entry) => {
        log[level](event, { ...fields, ...clean(entry) });
    }]));
}

function io(ctx, config, clean) {
    const { card, threadId } = ctx;
    const artifacts = createArtifacts(config.dataDir, ctx.state);
    return {
        save: (name, value) => artifacts.write(card, threadId, name, clean(value)),
        read: (job, attempt, name) => {
            const thread = artifacts.latestThread(card, job, attempt);
            return thread === null ? null : artifacts.read(card, thread, name);
        },
        readOwn: (name) => artifacts.read(card, threadId, name),
        manifestFor(job, attempt) {
            const thread = artifacts.latestThread(card, job, attempt);
            return thread === null ? null : ctx.state.readManifest(card, thread);
        },
    };
}

function stepRuntime(ctx, config, step) {
    const secrets = [config.token, config.githubToken, config.sonar?.token, ...environmentSecrets(), ...(ctx.secrets ?? [])];
    const clean = (value) => scrub(value, secrets);
    const { card, project, job, attempt } = ctx;
    const log = scopedLog(ctx.log, { card, project, job, attempt, step }, clean);
    const usage = emptyTokens();
    const agents = [];
    const errorText = (error) => safeError(error, secrets);
    return {
        ...ctx, ...io(ctx, config, clean), secrets, log, clean, errorText, usage, agents,
        async callAgent(agent, run, input) {
            const onEvent = agentEventLogger(log, { step, maxToolCalls: input.limits?.maxToolCalls });
            let result;
            try {
                result = await run({ ...input, onEvent });
                return { result: clean(result), tokens: onEvent.totals(result) };
            } finally {
                addTokens(usage, onEvent.totals(result));
                agents.push(onEvent.finish(agent, result));
            }
        },
    };
}

// H1 uses the same activity names and stepAttempt counter for journal replay logging.
export function jobStep(name, config, execute) {
    return task(name, async (...args) => {
        const ctx = runContext();
        const run = stepRuntime(ctx, config, name);
        const attempts = ctx.stepAttempts ??= new Map();
        const stepAttempt = (attempts.get(name) ?? 0) + 1;
        attempts.set(name, stepAttempt);
        const started = performance.now();
        run.log.info("step_started", { details: { stepAttempt } });
        const fields = () => ({ duration_ms: performance.now() - started, tokens: run.usage, details: { stepAttempt, agents: run.agents } });
        try {
            const result = run.clean(await execute(run, ...args));
            run.log.info("step_succeeded", fields());
            return result;
        } catch (error) {
            const message = run.errorText(error);
            run.log.error("step_failed", { ...fields(), details: { stepAttempt, error: message } });
            // Preserve typed errors (e.g. lease loss) when safe, but never journal a credential.
            if (error instanceof Error && run.clean(error.message) === error.message) throw error;
            throw new Error(message);
        }
    });
}

export function requireArtifact(value, name) {
    if (value === null) throw new Error(`Missing ${name} artifact`);
    return value;
}

export function tokenCount(counts) {
    return (counts?.in ?? 0) + (counts?.out ?? 0);
}
