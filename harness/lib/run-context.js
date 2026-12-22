import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import { task } from "@future-agi/omega-core";
import { safeError, safeText } from "./config.js";

const runs = new AsyncLocalStorage();

export function withRunContext(ctx, fn) {
    return runs.run({ ctx, attempts: ctx.stepAttempts ?? new Map() }, fn);
}

export function runContext() {
    const run = runs.getStore();
    if (!run) throw new Error("No active harness run");
    return run.ctx;
}

// The active run's context, or undefined outside a run.
export const currentRunContext = () => runs.getStore()?.ctx;

export function loggedStep(name, fn, options) {
    return task(name, async (...args) => {
        const ctx = runContext();
        const { attempts } = runs.getStore();
        const stepAttempt = (attempts.get(name) ?? 0) + 1;
        attempts.set(name, stepAttempt);
        const { card, project, job, attempt, log } = ctx;
        const fields = { card, project, job, attempt, step: name };
        const started = performance.now();
        log.info("step_started", { ...fields, details: { stepAttempt } });
        let value;
        try {
            value = await fn(...args);
        } catch (error) {
            const message = safeError(error, ctx.secrets);
            log.error("step_failed", {
                ...fields, duration_ms: performance.now() - started, details: { stepAttempt, error: message },
            });
            // Omega also persists the thrown error message in the task journal.
            const original = error instanceof Error ? error.message : error;
            if (typeof original === "string" && safeText(original, ctx.secrets) !== original) throw new Error(message);
            throw error;
        }
        log.info("step_succeeded", { ...fields, duration_ms: performance.now() - started, details: { stepAttempt } });
        return value;
    }, options);
}
