import { safeError } from "./config.js";
import { createGitHub } from "./github.js";
import { createSonarClient } from "./sonar-client.js";
import { waitForAnalysis } from "./sonar-wait.js";

// The verdicts the board shows. Any other Sonar status is not a verdict yet, so the gate is "none".
const VERDICTS = new Map([["OK", "passed"], ["ERROR", "failed"]]);

function gateFields(gate, checkedAt) {
    return {
        status: VERDICTS.get(gate.status) ?? "none",
        checked_at: checkedAt,
        conditions: gate.conditions.map(({ metricKey, actualValue, errorThreshold, status }) => ({
            metric: metricKey, actual: actualValue ?? null, threshold: errorThreshold ?? null, ok: status === "OK",
        })),
    };
}

// Sends one project's Sonar gates after a merge. It runs in the background and never fails a card: each failure is one
// warning. A newer report for the same project replaces the older one, which stops waiting.
export function createGateReporter({
    board, log, shutdown, secrets = [], makeGitHub = createGitHub, makeSonar = createSonarClient, waitFor = waitForAnalysis,
    now = () => new Date().toISOString(),
}) {
    const running = new Map();

    // The main gate goes first: it needs no analysis, so the board gets it while the integration analysis is still running.
    async function sendMain(config, signal) {
        const gate = await makeSonar(config.sonar).projectGate();
        await board.gate(config.project, { target: "main", ...gateFields(gate, now()) }, signal);
    }

    async function sendIntegration(config, signal) {
        const github = makeGitHub({
            token: config.githubToken, repo: config.repo, baseBranch: config.baseBranch, integrationBranch: config.integrationBranch,
        });
        const pull = await github.findPull({ branch: config.integrationBranch, base: config.baseBranch });
        if (!pull) return;
        const { token, projectKey, baseUrl } = config.sonar;
        await waitFor({ token, projectKey, baseUrl, pr: pull.number, sha: pull.head.sha, log, signal, ...config.sonarPoll });
        const gate = await makeSonar(config.sonar).gate(pull.number);
        await board.gate(config.project, { target: "integration", commit: pull.head.sha, ...gateFields(gate, now()) }, signal);
    }

    async function guarded(config, target, signal, work) {
        if (signal.aborted) return;
        try {
            await work();
        } catch (error) {
            if (signal.aborted) return;
            const redactions = [...secrets, config.githubToken, config.sonar.token];
            log.warn("recovery", {
                project: config.project, details: { reason: "gate_report_failed", target, error: safeError(error, redactions) },
            });
        }
    }

    async function publish(config, signal) {
        await guarded(config, "main", signal, () => sendMain(config, signal));
        await guarded(config, "integration", signal, () => sendIntegration(config, signal));
    }

    // The promise never rejects. The dispatcher does not wait for it, but shutdown does, through settled().
    function report(config) {
        if (!config?.project || !config.sonar?.projectKey) return Promise.resolve();
        const { project } = config;
        running.get(project)?.controller.abort("superseded");
        const controller = new AbortController();
        const entry = { controller };
        entry.done = publish(config, AbortSignal.any([shutdown, controller.signal])).finally(() => {
            if (running.get(project) === entry) running.delete(project);
        });
        running.set(project, entry);
        return entry.done;
    }

    return {
        report,
        settled: () => Promise.allSettled([...running.values()].map(({ done }) => done)),
    };
}
