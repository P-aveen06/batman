import { fork, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appEnv } from "./config.js";
import { runCheckSuite } from "./checks/index.js";
import { isFailedCheck } from "./check-status.js";
import { truncateBytes } from "./sanitize.js";
import { assertWritableForInstall } from "./workspace-permissions.js";

const WORKER = fileURLToPath(import.meta.url);
const MAX_OUTPUT = 1024 * 1024;
const MAX_FAILURES = 4 * 1024;

async function runCommand(command, cwd) {
    if (!command) return { pass: true, output: "" };
    const child = spawn(command, [], { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8");
        stream.on("data", (chunk) => { output = (output + chunk).slice(-MAX_OUTPUT); });
    }
    const pass = await new Promise((resolve) => {
        child.once("error", () => resolve(false));
        child.once("close", (code) => resolve(code === 0));
    });
    return { pass, output };
}

async function runInWorker({ appConfig, checks, testCmd }) {
    const { repoDir, installCmd } = appConfig;
    const install = await runCommand(installCmd, repoDir);
    const test = install.pass ? await runCommand(testCmd, repoDir) : { pass: false, output: "Tests not run: install failed" };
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

function shortOutput(output, fallback) {
    return truncateBytes(output.trim() || fallback, 2048);
}

function checkFailure(check) {
    return `${check.id}: ${check.error ?? check.detail ?? check.steps?.findLast(({ passed }) => passed === false)?.detail ?? "Check failed"}`;
}

function summarize({ install, test, suite }, checks) {
    const suiteChecks = suite.results.map((result, index) => ({ title: checks[index].title, ...result }));
    const tests = [];
    if (!install.pass) tests.push({ name: "Install", message: shortOutput(install.output, "Install failed") });
    else if (!test.pass) tests.push({ name: "Test suite", message: shortOutput(test.output, "Tests failed") });
    const failures = [...tests.map(({ name, message }) => `${name}: ${message}`), ...suiteChecks.filter(isFailedCheck).map(checkFailure)];
    if (suite.appError && !suiteChecks.length) failures.push(suite.appError);
    return { pass: failures.length === 0, failures: truncateBytes(failures.join("\n"), MAX_FAILURES),
        checks: suiteChecks, tests, testsPass: test.pass };
}

export async function runWorkspaceChecks(run, config, name, checks) {
    const { app, dataDir } = config;
    const input = { appConfig: { ...app, repoDir: run.workspace }, checks, testCmd: app.testCmd };
    for (const cmd of [app.installCmd, app.testCmd, app.buildCmd, app.startCmd]) {
        if (run.secrets.some((secret) => secret && cmd?.includes(secret))) throw new Error("Check command contains a credential");
    }
    if (app.installCmd) await assertWritableForInstall(run.workspace);
    const { value, error } = run.clean(await checkInChild(input, appEnv(dataDir)));
    if (error !== undefined) throw new Error(error);
    const dir = join(dataDir, "state", "check-logs", `card-${run.card}`, run.threadId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${name}.log`), `${value.install.output}\n${value.test.output}\n`, { mode: 0o600 });
    return summarize(value, checks);
}
