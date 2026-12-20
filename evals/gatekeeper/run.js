import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { GATEKEEPER_VERSION, judgeReviewCheck, runFixBrief } from "../../harness/agents/gatekeeper.js";
import { decideValidation } from "../../harness/lib/decide.js";
import { collectFindings } from "../../harness/lib/findings.js";
import { createOpenCodeProvider, readModelConfig } from "../../harness/lib/model.js";
import { createReplaySonarClient } from "../../harness/lib/sonar-client.js";
import { extractCommit, prepareSampleCheckout } from "../planner/sample.js";
import { chooseRuns } from "../report-run.js";
import { scoreGatekeeper } from "./scoring.js";

const exec = promisify(execFile);
const DIR = dirname(fileURLToPath(import.meta.url));

async function readFixture(path, fallback) {
    try {
        return await readFile(path, "utf8");
    } catch (error) {
        if (error.code === "ENOENT" && fallback !== undefined) {
            return fallback;
        }
        throw error;
    }
}

async function readJson(path, fallback) {
    return JSON.parse(await readFixture(path, JSON.stringify(fallback)));
}

async function isRecorded({ mode, caseDir }) {
    if (mode === "judge") {
        return true;
    }
    try {
        if (!(await stat(join(caseDir, "sonar"))).isDirectory()) {
            throw new Error(`${caseDir}/sonar is not a directory.`);
        }
        return true;
    } catch (error) {
        if (error.code === "ENOENT") {
            return false;
        }
        throw error;
    }
}

async function commonInput({ id, caseDir }) {
    const [card, remarks, diff, expected, checks] = await Promise.all([
        readJson(join(caseDir, "card.json"), { title: `Gatekeeper fixture ${id}` }),
        readFixture(join(caseDir, "remarks.txt"), ""), readFixture(join(caseDir, "patch.diff")),
        readJson(join(caseDir, "expected.json")), readJson(join(caseDir, "checks.json"), []),
    ]);
    return { card, remarks, diff, expected, checks };
}

function prepareJudge({ card, remarks, diff, expected, checks }) {
    if (checks.length !== 1 || checks[0].type !== "review") {
        throw new Error("A judge fixture must contain exactly one review check.");
    }
    return { expected, input: { mode: "judge", card, remarks, diff, check: checks[0] } };
}

async function applyPatch(repoDir, patchPath) {
    const env = { ...process.env };
    delete env.OPENCODE_API_KEY;
    delete env.SONAR_TOKEN;
    const options = { cwd: repoDir, env };
    await exec("patch", ["--batch", "--forward", "-p1", "-i", patchPath], options);
    const { stdout } = await exec("git", ["apply", "--numstat", "-z", "--", patchPath], options);
    return stdout.split("\0").filter(Boolean).map((row) => {
        const [, added, deleted, file] = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/u.exec(row);
        return { file, added: Number(added) || 0, deleted: Number(deleted) || 0 };
    });
}

async function prepareBrief(caseDir, common, workspace) {
    const { card, remarks, expected, checks } = common;
    const [plan, tests, previousBrief, previousFindings] = await Promise.all([
        readJson(join(caseDir, "plan.json"), { summary: "Review the proposed changes." }),
        readJson(join(caseDir, "tests.json"), { pass: true, failures: [] }),
        readJson(join(caseDir, "previous-brief.json"), null), readJson(join(caseDir, "previous-findings.json"), []),
    ]);
    const { repoDir } = workspace;
    const sonar = createReplaySonarClient(join(caseDir, "sonar"));
    const gate = await sonar.gate();
    const findingsResult = await collectFindings({ sonar: { ...sonar, gate: () => gate }, repoDir, checks,
        tests: tests.failures, previousFindings });
    const attempt = previousBrief === null ? 1 : 2;
    return { expected, input: { ...workspace, card, plan, remarks, findingsResult, sonar,
        gate, checks, testsPass: tests.pass, attempt, maxAttempts: attempt, previousBrief } };
}

async function prepareCase(testCase, unpack) {
    const { id, caseDir } = testCase;
    const common = await commonInput(testCase);
    const tempDir = await mkdtemp(join(tmpdir(), `gatekeeper-${id}-`));
    const repoDir = join(tempDir, "repo");
    const dispose = () => rm(tempDir, { recursive: true, force: true });
    try {
        await mkdir(repoDir);
        await unpack(repoDir);
        const diffStat = await applyPatch(repoDir, join(caseDir, "patch.diff"));
        const prepared = testCase.mode === "judge" ? prepareJudge(common) : await prepareBrief(caseDir, common,
            { repoDir, diffStat, cacheDir: join(tempDir, "rule-cache") });
        return { ...prepared, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}

async function executeCase(input, provider, onEvent) {
    if (input.mode === "judge") {
        return judgeReviewCheck({ ...input, provider, onEvent });
    }
    const { gate, checks, testsPass, findingsResult } = input;
    const result = await runFixBrief({ ...input, provider, onEvent });
    const decision = await decideValidation({ checks, testsPass, gate, findingsResult,
        fixBrief: result.brief, sonarReported: ["OK", "WARN", "ERROR"].includes(gate.status) });
    return { ...result, ...decision };
}

async function repeatCase(id, repeat, { input, expected }, provider, eventsPath) {
    const events = [];
    let trace;
    let totals;
    const started = performance.now();
    const result = await executeCase(input, provider, (event, evidence) => {
        events.push({ case: id, repeat, ...event });
        if (evidence) {
            trace = evidence;
            totals = event;
        }
    });
    const durationMs = performance.now() - started;
    if (events.length) {
        await appendFile(eventsPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
    }
    const { turns, usage, toolCalls = 0, stopReason, repairs } = totals ?? result;
    const scores = await scoreGatekeeper({ ...result, usage }, expected, trace,
        { findings: input.findingsResult?.findings, repoDir: input.repoDir });
    return { case: id, repeat, ...scores, result, turns, toolCalls, stopReason, repairs,
        tokens: scores.efficiency.tokens, cacheHitRatio: scores.efficiency.cacheHitRatio, durationMs };
}

function printResults({ cases, resultsPath, eventsPath }) {
    for (const { id, runs } of cases) {
        for (const run of runs) {
            const layers = ["shape", "answer", "efficiency"].map((key) => `${key}=${run[key].passed ? "pass" : "fail"}`);
            console.log(`${id} #${run.repeat}: ${layers.join(" ")}; ${run.turns ?? "—"} turns, ${run.toolCalls} tools, ` +
                `${run.tokens?.totalTokens ?? "—"} tokens, cache ${run.cacheHitRatio?.toFixed(2) ?? "—"}`);
        }
    }
    const ran = cases.filter(({ runs }) => runs.length > 0);
    const passed = ran.filter((entry) => entry.passed).length;
    console.log(`${passed}/${ran.length} cases passed (${cases.length - ran.length} skipped). Results: ${basename(resultsPath)}; events: ${basename(eventsPath)}`);
    return passed === ran.length;
}

export async function runEval({ dir = DIR, args = [], unpack, createProvider, now = new Date(), onSkip = () => {} }) {
    const root = resolve(dir);
    const { chosen, repeats } = chooseRuns(args, await readJson(join(root, "cases.json")));
    const selected = await Promise.all(chosen.map(async (entry) => {
        const testCase = { ...entry, caseDir: join(root, "fixtures", entry.id) };
        return { ...testCase, recorded: await isRecorded(testCase) };
    }));
    for (const { id, recorded } of selected) {
        if (!recorded) {
            onSkip(id);
        }
    }
    // Create the first provider before extracting a checkout, but require none for an all-skipped selection.
    let firstProvider = selected.some(({ recorded }) => recorded) ? createProvider() : undefined;
    const timestamp = now.toISOString();
    const minute = `${timestamp.slice(0, 10)}-${timestamp.slice(11, 16).replace(":", "")}`;
    const stem = `${minute}-${GATEKEEPER_VERSION}`;
    const resultsDir = join(root, "results");
    const resultsPath = join(resultsDir, `${stem}.json`);
    const eventsPath = join(resultsDir, `${stem}.events.jsonl`);
    await mkdir(resultsDir, { recursive: true });
    await writeFile(eventsPath, "", { flag: "wx" });
    const cases = [];
    for (const testCase of selected) {
        const { id, recorded } = testCase;
        if (!recorded) {
            cases.push({ id, status: "not recorded", runs: [] });
            continue;
        }
        const prepared = await prepareCase(testCase, unpack);
        try {
            const runs = [];
            for (let repeat = 1; repeat <= repeats; repeat++) {
                const provider = firstProvider ?? createProvider();
                firstProvider = undefined;
                runs.push(await repeatCase(id, repeat, prepared, provider, eventsPath));
            }
            cases.push({ id, passed: runs.every(({ passed }) => passed), runs });
        } finally {
            await prepared.dispose();
        }
    }
    const report = { version: GATEKEEPER_VERSION, timestamp, repeats, cases };
    await writeFile(resultsPath, `${JSON.stringify(report, null, 4)}\n`, { flag: "wx" });
    return { ...report, resultsPath, eventsPath };
}

async function runCli() {
    let sample;
    const result = await runEval({ args: process.argv.slice(2),
        async unpack(repoDir) {
            sample ??= prepareSampleCheckout(join(DIR, "../planner/.cache"));
            await extractCommit(await sample, repoDir);
        },
        createProvider: () => createOpenCodeProvider(readModelConfig()),
        onSkip: (id) => console.log(`${id}: not recorded (skipped).`),
    });
    return printResults(result);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        process.exitCode = await runCli() ? 0 : 1;
    } catch (error) {
        console.error(`${GATEKEEPER_VERSION} eval: ${error.message}`);
        process.exitCode = 1;
    }
}
