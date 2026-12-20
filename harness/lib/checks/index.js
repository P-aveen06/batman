import { prepareApp, withApp } from "./app-runner.js";
import { runHttpCheck } from "./http-runner.js";
import { validateRunnableChecks } from "./schema.js";
import { openUiBrowser, runUiCheck } from "./ui-runner.js";

const runnerError = ({ id, type }, error) => ({ id, type, passed: false, steps: [], error });

export async function runCheckSuite(checks, appConfig, { launchBrowser } = {}) {
    const validation = validateRunnableChecks(checks);
    if (!validation.valid) {
        throw new Error(`Invalid acceptance checks: ${JSON.stringify(validation.errors)}`);
    }
    const building = performance.now();
    try {
        await prepareApp(appConfig);
    } catch (error) {
        const results = checks.map((check) => runnerError(check, error.message));
        return { results, buildMs: performance.now() - building, startMs: 0, buildFailed: true };
    }
    const buildMs = performance.now() - building;
    const { requestTimeoutMs } = appConfig;
    const results = [];
    let startMs = 0;
    let appError;
    let browserLaunch;
    let browser;
    try {
        for (const check of checks) {
            if (appError !== undefined) {
                results.push(runnerError(check, `Not run: ${appError}`));
                continue;
            }
            let ready = false;
            const run = async (baseUrl) => {
                ready = true;
                if (check.type === "http") {
                    return runHttpCheck(check, baseUrl, { requestTimeoutMs });
                }
                browserLaunch ??= openUiBrowser(launchBrowser);
                browser = await browserLaunch;
                return runUiCheck(check, baseUrl, browser);
            };
            try {
                results.push(await withApp(appConfig, run, (durationMs) => { startMs += durationMs; }));
            } catch (error) {
                if (!ready) {
                    appError = error.message;
                }
                results.push(runnerError(check, error.message));
            }
        }
    } finally {
        await browser?.close();
    }
    return { results, buildMs, startMs, buildFailed: false, appError };
}

export async function runChecks(checks, appConfig, options) {
    return (await runCheckSuite(checks, appConfig, options)).results;
}

export function matchesBaseline({ purpose }, result) {
    if (purpose === "regression") {
        return result.passed;
    }
    return purpose === "reproduces" && result.steps.at(-1)?.assertionFailed === true;
}
