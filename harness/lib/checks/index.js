import { prepareApp, withApp } from "./app-runner.js";
import { runHttpCheck } from "./http-runner.js";
import { validateChecks } from "./schema.js";

const runnerError = (id, error) => ({ id, passed: false, steps: [], error });

export async function runCheckSuite(checks, appConfig) {
    const validation = validateChecks(checks);
    if (!validation.valid) {
        throw new Error(`Invalid acceptance checks: ${JSON.stringify(validation.errors)}`);
    }
    const building = performance.now();
    try {
        await prepareApp(appConfig);
    } catch (error) {
        const results = checks.map(({ id }) => runnerError(id, error.message));
        return { results, buildMs: performance.now() - building, startMs: 0, buildFailed: true };
    }
    const buildMs = performance.now() - building;
    const { requestTimeoutMs } = appConfig;
    const results = [];
    let startMs = 0;
    let appError;
    for (const check of checks) {
        if (appError !== undefined) {
            results.push(runnerError(check.id, `Not run: ${appError}`));
            continue;
        }
        let ready = false;
        const run = (baseUrl) => {
            ready = true;
            return runHttpCheck(check, baseUrl, { requestTimeoutMs });
        };
        try {
            results.push(await withApp(appConfig, run, (durationMs) => { startMs += durationMs; }));
        } catch (error) {
            if (!ready) {
                appError = error.message;
            }
            results.push(runnerError(check.id, error.message));
        }
    }
    return { results, buildMs, startMs, buildFailed: false, appError };
}

export async function runChecks(checks, appConfig) {
    return (await runCheckSuite(checks, appConfig)).results;
}

export function matchesBaseline({ purpose }, result) {
    if (purpose === "regression") {
        return result.passed;
    }
    return purpose === "reproduces" && result.steps.at(-1)?.assertionFailed === true;
}
