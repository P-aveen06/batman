import { isRunnerError, matchesBaseline, runCheckSuite } from "./index.js";
import { describeUiStep } from "./ui-runner.js";

function oneLine(value, limit = 160) {
    const text = String(value).replace(/\s+/gu, " ").replaceAll("<", "\\u003c");
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function summarizeStep({ request, response, action, detail }, index) {
    if (action !== undefined) {
        return `step ${index + 1} ${oneLine(describeUiStep(action))}: ${oneLine(detail)}`;
    }
    const actual = response === null ? "no HTTP response" :
        `HTTP ${response.status}, body ${oneLine(JSON.stringify(response.json ?? response.nonJson ?? null))}`;
    return `step ${index + 1} ${request.method} ${oneLine(request.path)}: ${actual} (${oneLine(detail)})`;
}

const FRESH_APP_NOTE = " Note: each check starts on a fresh app with no data.";

function missingUiData({ action: { action }, detail, assertionFailed }) {
    if (action === "expectText") {
        return assertionFailed === true;
    }
    if (action === "fill" || action === "click") {
        // A locator can time out even after finding a control (for example, if it is disabled).
        return /\b(?:timeout|timed out|missing|not found|could not find)\b/iu.test(detail) && !detail.includes("locator resolved to");
    }
    return detail === "Navigation returned HTTP 404.";
}

function missingHttpData({ response, detail }) {
    if (detail.startsWith("Could not capture ") || detail.startsWith("Expected the JSON body to have key ")) {
        return true;
    }
    if (response?.status === 404 && detail.startsWith("Expected HTTP ")) {
        return true;
    }
    const body = response?.json;
    const empty = body === null || (typeof body === "object" && Object.keys(body).length === 0);
    return empty && detail.startsWith("JSON body did not ");
}

function mismatch(check, result) {
    if (isRunnerError(result) || matchesBaseline(check, result)) {
        return null;
    }
    const { id, type, steps, passed } = result;
    if (check.purpose === "reproduces" && passed) {
        const summary = steps.slice(0, 3).map(summarizeStep).join("; ");
        const more = steps.length > 3 ? `; ${steps.length - 3} more steps` : "";
        const evidence = type === "ui" ? "Actions" : "Responses";
        return `${id} passes on current code, so it does not reproduce the problem. ${evidence}: ${summary}${more}`;
    }
    const lastStep = steps.at(-1);
    const reason = check.purpose === "regression"
        ? "is a regression check but fails on current code"
        : "could not verify reproduction on current code";
    const missingData = type === "ui" ? missingUiData(lastStep) : missingHttpData(lastStep);
    return `${id} ${reason}: ${summarizeStep(lastStep, steps.length - 1)}${missingData ? FRESH_APP_NOTE : ""}`;
}

function selfCheckOutcome(appError, results, errors) {
    if (appError !== undefined) {
        return { status: "app_failed", reason: appError };
    }
    const runnerFailure = results.find(isRunnerError);
    if (runnerFailure) {
        return { status: "runner_error", reason: runnerFailure.error };
    }
    return { status: errors.length ? "failed" : "passed" };
}

export async function runSelfCheck(checks, { appDir, appConfig, launchBrowser }, round, onRound) {
    const started = performance.now();
    const suite = await runCheckSuite(checks, { ...appConfig, repoDir: appDir ?? appConfig.repoDir }, { launchBrowser, retryRunnerErrors: true });
    const results = suite.results.map((result, index) => ({
        ...result, purpose: checks[index].purpose, mismatch: mismatch(checks[index], result),
    }));
    const errors = results.flatMap((result) => result.mismatch === null ? [] : [result.mismatch]);
    const outcome = selfCheckOutcome(suite.appError, results, errors);
    onRound({
        round, ...outcome, durationMs: performance.now() - started, buildMs: suite.buildMs, startMs: suite.startMs,
        results: results.map(({ steps: _steps, ...result }) => result),
    });
    return { report: { ...outcome, rounds: round, results }, errors };
}
