import { prepareApp, withApp } from "./app-runner.js";
import { runHttpCheck } from "./http-runner.js";
import { validateRunnableChecks } from "./schema.js";
import { openUiBrowser, runUiCheck } from "./ui-runner.js";

const runnerError = ({ id, type }, error) => ({ id, type, passed: false, steps: [], error });

export const isRunnerError = (result) => result.error !== undefined;

async function prepareSuite(appConfig, retryRunnerErrors) {
    const prepare = () => prepareApp(appConfig).catch((error) => ({ error: error.message }));
    let failure = await prepare();
    if (failure && retryRunnerErrors) {
        failure = await prepare();
    }
    return failure?.error;
}

async function runAppCheck(check, appConfig, run, onStart) {
    let ready = false;
    try {
        const result = await withApp(appConfig, (baseUrl) => {
            ready = true;
            return run(check, baseUrl);
        }, onStart);
        return { result };
    } catch (error) {
        return { result: runnerError(check, error.message), appError: ready ? undefined : error.message };
    }
}

function checkSession(appConfig, launchBrowser) {
    let browser;
    return {
        async run(check, baseUrl) {
            if (check.type === "http") {
                return runHttpCheck(check, baseUrl, { requestTimeoutMs: appConfig.requestTimeoutMs });
            }
            browser ??= await openUiBrowser(launchBrowser);
            return runUiCheck(check, baseUrl, browser);
        },
        async close() {
            const opened = browser;
            browser = undefined;
            await opened?.close();
        },
    };
}

export async function runCheckSuite(checks, appConfig, { launchBrowser, retryRunnerErrors = false } = {}) {
    const validation = validateRunnableChecks(checks);
    if (!validation.valid) {
        throw new Error(`Invalid acceptance checks: ${JSON.stringify(validation.errors)}`);
    }
    const building = performance.now();
    const buildError = await prepareSuite(appConfig, retryRunnerErrors);
    const buildMs = performance.now() - building;
    if (buildError !== undefined) {
        const results = checks.map((check) => runnerError(check, buildError));
        return { results, buildMs, startMs: 0, buildFailed: true, appError: buildError };
    }
    const results = [];
    let startMs = 0;
    let appError;
    const session = checkSession(appConfig, launchBrowser);
    try {
        for (const check of checks) {
            if (appError !== undefined && !retryRunnerErrors) {
                results.push(runnerError(check, `Not run: ${appError}`));
                continue;
            }
            let startRetries = 0;
            const attempt = () => runAppCheck(check, appConfig, session.run, (durationMs, retry) => {
                startMs += durationMs;
                startRetries += retry;
            });
            let outcome = await attempt();
            if (retryRunnerErrors && isRunnerError(outcome.result)) {
                if (check.type === "ui" && outcome.appError === undefined) {
                    // A browser that just failed may be unusable on the next attempt.
                    await session.close().catch(() => {});
                }
                outcome = await attempt();
                outcome.result.runnerRetries = 1;
            }
            appError ??= outcome.appError;
            if (startRetries > 0) {
                outcome.result.startRetries = startRetries;
            }
            results.push(outcome.result);
        }
    } finally {
        await session.close();
    }
    return { results, buildMs, startMs, buildFailed: false, appError };
}

export async function runChecks(checks, appConfig, options) {
    return (await runCheckSuite(checks, appConfig, options)).results;
}

export function matchesBaseline({ purpose }, result) {
    if (isRunnerError(result)) {
        return false;
    }
    if (purpose === "regression") {
        return result.passed;
    }
    return purpose === "reproduces" && result.steps.at(-1)?.assertionFailed === true;
}
