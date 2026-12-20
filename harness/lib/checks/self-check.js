import { matchesBaseline, runCheckSuite } from "./index.js";

function oneLine(value, limit = 160) {
    const text = String(value).replace(/\s+/gu, " ").replaceAll("<", "\\u003c");
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function summarizeStep({ request, response, detail }, index) {
    const actual = response === null ? "no HTTP response" :
        `HTTP ${response.status}, body ${oneLine(JSON.stringify(response.json ?? response.nonJson ?? null))}`;
    return `step ${index + 1} ${request.method} ${oneLine(request.path)}: ${actual} (${oneLine(detail)})`;
}

function mismatch(check, result) {
    if (matchesBaseline(check, result)) {
        return null;
    }
    const { id, steps, error, passed } = result;
    if (check.purpose === "reproduces" && passed) {
        const summary = steps.slice(0, 3).map(summarizeStep).join("; ");
        const more = steps.length > 3 ? `; ${steps.length - 3} more steps` : "";
        return `${id} passes on current code, so it does not reproduce the problem. Responses: ${summary}${more}`;
    }
    const failure = error === undefined ? summarizeStep(steps.at(-1), steps.length - 1) : oneLine(error);
    if (check.purpose === "regression") {
        return `${id} is a regression check but fails on current code: ${failure}`;
    }
    return `${id} could not verify reproduction on current code: ${failure}`;
}

export async function runSelfCheck(checks, { appDir, appConfig }, round, onRound) {
    const started = performance.now();
    const suite = await runCheckSuite(checks, { ...appConfig, repoDir: appDir });
    const results = suite.results.map((result, index) => ({
        ...result, purpose: checks[index].purpose, mismatch: mismatch(checks[index], result),
    }));
    const errors = results.flatMap((result) => result.mismatch === null ? [] : [result.mismatch]);
    const outcome = suite.appError === undefined
        ? { status: errors.length ? "failed" : "passed" }
        : { status: "app_failed", reason: suite.appError };
    onRound({
        round, ...outcome, durationMs: performance.now() - started, buildMs: suite.buildMs, startMs: suite.startMs,
        results: results.map(({ id, purpose, passed, mismatch }) => ({ id, purpose, passed, mismatch })),
    });
    return {
        report: { ...outcome, rounds: round, results },
        errors: suite.buildFailed || suite.appError !== undefined ? [] : errors,
    };
}
