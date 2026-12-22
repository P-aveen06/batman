import { fork } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appEnv } from "./config.js";
import { runCheckSuite } from "./checks/index.js";
import { isFailedCheck } from "./check-status.js";
import { truncateBytes } from "./sanitize.js";
import { installDependencies } from "./install-dependencies.js";
import { COMMAND_LIMITS_MS, runShell, stoppedLine } from "./run-shell.js";

const WORKER = fileURLToPath(import.meta.url);
const MAX_OUTPUT = 1024 * 1024;
const MAX_FAILURES = 4 * 1024;
const MAX_MESSAGE = 2048;

async function runCommand(command, cwd, timeoutMs) {
    if (!command) return { pass: true, output: "" };
    let output = "";
    const { code, timedOut } = await runShell(command, {
        cwd, timeoutMs, onOutput: (chunk) => { output = (output + chunk).slice(-MAX_OUTPUT); },
    });
    return { pass: code === 0 && !timedOut, output, stop: timedOut ? stoppedLine(timeoutMs) : undefined };
}

async function runInWorker({ appConfig, checks, testCmd, limits }) {
    const { repoDir, installCmd } = appConfig;
    const install = await installDependencies(repoDir, installCmd, (command, cwd) => runCommand(command, cwd, limits.install));
    const test = install.pass ? await runCommand(testCmd, repoDir, limits.test) : { pass: false, output: "Tests not run: install failed" };
    const suite = install.pass && checks.length
        ? await runCheckSuite(checks, { ...appConfig, installCmd: undefined }) : { results: [] };
    return { install, test, suite };
}

// The existing suite inherits process.env when launching the build and app. Isolate that inheritance
// without changing the existing runner or temporarily mutating the dispatcher environment.
if (process.argv[2] === "--check-worker" && process.send) {
    process.once("message", async (input) => {
        try {
            process.send({ value: await runInWorker(input) });
        } catch (error) {
            process.send({ error: error.message });
        } finally {
            process.disconnect();
        }
    });
}

async function checkInChild(input, env) {
    const worker = fork(WORKER, ["--check-worker"], {
        env, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const result = new Promise((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("exit", () => reject(new Error("Check worker exited without a result")));
        worker.once("error", () => reject(new Error("Could not run check worker")));
        worker.send(input, (error) => { if (error) reject(new Error("Could not send input to check worker")); });
    });
    return result;
}

// A command that did not finish ends with the line that says so, in the check log and in the summary.
function transcript({ output, stop }) {
    return stop ? `${output}\n${stop}` : output;
}

// The start of the output, then the stop line: the cut must never remove the line that says the command did not finish.
function shortOutput(result, fallback) {
    const tail = result.stop ? `\n${result.stop}` : "";
    return truncateBytes(result.output.trim() || fallback, MAX_MESSAGE - Buffer.byteLength(tail)) + tail;
}

function checkFailure(check) {
    return `${check.id}: ${check.error ?? check.detail ?? check.steps?.findLast(({ passed }) => passed === false)?.detail ?? "Check failed"}`;
}

function summarize({ install, test, suite }, checks) {
    const suiteChecks = suite.results.map((result, index) => ({ title: checks[index].title, ...result }));
    const tests = [];
    if (!install.pass) tests.push({ name: "Install", message: shortOutput(install, "Install failed") });
    else if (!test.pass) tests.push({ name: "Test suite", message: shortOutput(test, "Tests failed") });
    const failures = [...tests.map(({ name, message }) => `${name}: ${message}`), ...suiteChecks.filter(isFailedCheck).map(checkFailure)];
    if (suite.appError && !suiteChecks.length) failures.push(suite.appError);
    return { pass: failures.length === 0, failures: truncateBytes(failures.join("\n"), MAX_FAILURES),
        checks: suiteChecks, tests, testsPass: test.pass };
}

export async function runWorkspaceChecks(run, config, name, checks, limits = COMMAND_LIMITS_MS) {
    const { app, dataDir } = config;
    const input = { appConfig: { ...app, repoDir: run.workspace }, checks, testCmd: app.testCmd, limits };
    for (const cmd of [app.installCmd, app.testCmd, app.buildCmd, app.startCmd]) {
        if (run.secrets.some((secret) => secret && cmd?.includes(secret))) throw new Error("Check command contains a credential");
    }
    const { value, error } = run.clean(await checkInChild(input, appEnv(dataDir)));
    if (error !== undefined) throw new Error(error);
    const dir = join(dataDir, "state", "check-logs", `card-${run.card}`, run.threadId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${name}.log`), `${transcript(value.install)}\n${transcript(value.test)}\n`, { mode: 0o600 });
    return summarize(value, checks);
}

// The checks are frozen after attempt 1. The one exception is a set that could not pass: its replacement is kept with the
// plan, because the board only takes checks on attempt 1.
export function currentChecks(run, card, attempt) {
    const plan = run.read("build", attempt, "plan");
    return plan?.replacedChecks ? plan.acceptanceChecks : card.acceptance_checks ?? [];
}
