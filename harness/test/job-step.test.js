import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { entrypoint, ModelProviderHttpError } from "@future-agi/omega-core";
import { BlockedError, blockerFor, cleanBlocker } from "../lib/blockers.js";
import { jobStep, STEP_RETRY } from "../lib/job-step.js";
import { withRunContext } from "../lib/run-context.js";

const secret = ["sk", "live-job-step-secret-0123"].join("-");
// The same policy with no waiting, so that the tries run at once.
const fast = { ...STEP_RETRY, initialIntervalMs: 0, maxIntervalMs: 0 };
const outage = (message = "Model provider opencode failed: 503") => new ModelProviderHttpError(message, 503);

function fixture(secrets = []) {
    const events = [];
    const record = (level) => (event, entry) => events.push({ level, event, entry });
    const ctx = {
        card: { id: 7 }, project: "batman", job: "build", attempt: 1, threadId: "thread-1", secrets,
        workspace: join(tmpdir(), "job-step-test"), log: { info: record("info"), warn: record("warn"), error: record("error") },
    };
    const config = { dataDir: join(tmpdir(), "job-step-test-data") };
    const failures = () => events.filter(({ event }) => event === "step_failed").map(({ entry }) => entry);
    return { ctx, config, events, failures };
}

// Runs one step inside an entrypoint, the way a job does, with an optional workflow signal.
function invokeStep({ ctx, step, signal }) {
    const workflow = entrypoint({ name: "step-test" }, async () => step());
    return withRunContext(ctx, () => workflow.invoke({}, { threadId: ctx.threadId, signal }));
}

test("the step policy waits about 5, 15 and then 45 seconds, without jitter, and cannot be changed", () => {
    assert.equal(Object.isFrozen(STEP_RETRY), true);
    assert.deepEqual([STEP_RETRY.maxAttempts, STEP_RETRY.initialIntervalMs, STEP_RETRY.backoffFactor, STEP_RETRY.maxIntervalMs, STEP_RETRY.jitter],
        [4, 5_000, 3, 45_000, false]);
});

test("a transient failure is tried again, and the step finishes on the third try", async () => {
    const { ctx, config, failures, events } = fixture();
    let calls = 0;
    const step = jobStep("01-test", { ...config, stepRetry: fast }, async () => {
        calls += 1;
        if (calls < 3) throw outage();
        return "done";
    });
    assert.equal(await invokeStep({ ctx, step }), "done");
    assert.equal(calls, 3);
    assert.deepEqual(failures().map((entry) => entry.details.stepAttempt), [1, 2]);
    assert.ok(failures().every((entry) => entry.details.retry === true));
    assert.equal(events.filter(({ event }) => event === "step_started").length, 3);
    assert.equal(events.filter(({ event }) => event === "step_succeeded").length, 1);
});

test("a permanent failure and a usage limit are not tried again", async () => {
    for (const error of [new ModelProviderHttpError("Model provider opencode failed: 400 bad request", 400),
        new ModelProviderHttpError("Model provider opencode failed: 402 payment required", 402)]) {
        const { ctx, config, failures } = fixture();
        let calls = 0;
        const step = jobStep("01-test", { ...config, stepRetry: fast }, async () => {
            calls += 1;
            throw error;
        });
        await assert.rejects(invokeStep({ ctx, step }), error);
        assert.equal(calls, 1);
        assert.equal(failures()[0].details.retry, undefined);
    }
});

test("the last try's failure is final, and it is logged without the retry flag", async () => {
    const { ctx, config, failures } = fixture();
    let calls = 0;
    const step = jobStep("01-test", { ...config, stepRetry: fast }, async () => {
        calls += 1;
        throw outage();
    });
    await assert.rejects(invokeStep({ ctx, step }), { status: 503 });
    assert.equal(calls, STEP_RETRY.maxAttempts);
    const retried = failures().map((entry) => entry.details.retry);
    assert.deepEqual(retried, [true, true, true, undefined]);
});

test("a hold during the wait before a try ends the step at once, without another try", async () => {
    const { ctx, config } = fixture();
    const controller = new AbortController();
    const reason = new Error("run held");
    const slow = { ...STEP_RETRY, initialIntervalMs: 60_000, maxIntervalMs: 60_000 };
    let calls = 0;
    const step = jobStep("01-test", { ...config, stepRetry: slow }, async () => {
        calls += 1;
        setImmediate(() => controller.abort(reason));
        throw outage();
    });
    const started = Date.now();
    await assert.rejects(invokeStep({ ctx, step, signal: controller.signal }), (error) => error === reason);
    assert.ok(Date.now() - started < 5_000, "the wait should end when the run is held");
    assert.equal(calls, 1);
});

test("an error whose message holds a secret is replaced, and the replacement keeps what the error said about retrying", async () => {
    const { ctx, config } = fixture([secret]);
    const step = jobStep("01-test", { ...config, stepRetry: { ...fast, maxAttempts: 1 } }, async () => {
        throw new ModelProviderHttpError(`Model provider opencode failed: 429 ${secret}`, 429, 5_000);
    });
    const error = await invokeStep({ ctx, step }).catch((failure) => failure);
    assert.equal(error.message.includes(secret), false);
    assert.deepEqual({ kind: error.failureKind, retryAfterMs: error.retryAfterMs, source: error.source },
        { kind: "transient", retryAfterMs: 5_000, source: "opencode" });
});

test("an error whose message holds a secret is replaced, and the replacement keeps the blocker that the error implied", async () => {
    const { ctx, config } = fixture([secret]);
    const step = jobStep("01-test", { ...config, stepRetry: { ...fast, maxAttempts: 1 } }, async () => {
        throw new BlockedError("builder_failed", `Builder stopped with ${secret}`, "03-run-tirion");
    });
    const error = await invokeStep({ ctx, step }).catch((failure) => failure);
    assert.equal(error.message.includes(secret), false);
    assert.deepEqual(cleanBlocker(blockerFor(error), error.message, []), { code: "builder_failed", detail: error.message, step: "03-run-tirion" });
});
