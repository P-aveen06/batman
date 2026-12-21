import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cacheHitRatio, PLANNER_VERSION, runPlanner } from "../../harness/agents/planner.js";
import { createOpenCodeProvider, readModelConfig } from "../../harness/lib/model.js";
import { prepareFixedSample, prepareSample } from "./sample.js";
import { caseOutcome, rescoreResults, runOutcome, scoreChecks, scorePlan, scoreTrace } from "./scoring.js";

const DIR = dirname(fileURLToPath(import.meta.url));

export function selectCases(args, cases) {
    const { values } = parseArgs({ args, options: {
        cases: { type: "string" }, repeats: { type: "string" }, "no-map": { type: "boolean" }, rescore: { type: "string" },
    } });
    if (values.rescore !== undefined) {
        if (values.cases !== undefined || values.repeats !== undefined || values["no-map"]) {
            throw new Error("--rescore cannot be combined with --cases, --repeats, or --no-map.");
        }
        return { rescore: values.rescore };
    }
    const repeatArg = values.repeats ?? "1";
    const repeats = Number(repeatArg);
    if (!/^\d+$/.test(repeatArg) || !Number.isSafeInteger(repeats) || repeats < 1) {
        throw new Error("--repeats must be a positive integer.");
    }
    const requested = values.cases === undefined ? cases.map(({ card }) => card.id) : values.cases.split(",").map((id) => id.trim());
    const chosen = [...new Set(requested)].map((id) => {
        const testCase = cases.find(({ card }) => card.id === id);
        if (!testCase) {
            throw new Error(`Unknown planner eval case: ${id}.`);
        }
        return testCase;
    });
    return { chosen, repeats, noMap: values["no-map"] ?? false };
}

export async function evalRepeat(testCase, repeat, context) {
    const { baseline, fixed, provider, noMap, eventsPath } = context;
    const started = performance.now();
    const events = [];
    let result;
    let evidence;
    let error;
    try {
        result = await runPlanner({
            card: testCase.card, repoDir: baseline.repoDir, attempt: 1, provider: provider(),
            selfCheck: { appDir: baseline.repoDir, appConfig: baseline },
            limits: { includeRepoMap: !noMap }, onEvent(event, raw) {
                events.push(event);
                if (raw !== undefined) {
                    evidence = raw;
                }
            },
        });
    } catch (failure) {
        error = failure.message;
    }
    const durationMs = performance.now() - started;
    const id = testCase.card.id;
    if (events.length > 0) {
        await appendFile(eventsPath, `${events.map((event) => JSON.stringify({ case: id, repeat, ...event })).join("\n")}\n`);
    }
    const totals = result ?? events.findLast(({ type }) => type === "planner_done");
    const layer1 = scorePlan(result?.plan, testCase.expected);
    const layer2 = await scoreChecks(testCase, result?.acceptanceChecks, baseline, fixed).catch((failure) => ({ passed: false, detail: failure.message }));
    return {
        case: id, repeat, plannerVersion: PLANNER_VERSION,
        plan: result?.plan ?? null,
        acceptanceChecks: result?.acceptanceChecks ?? null,
        checkTypes: [...new Set(result?.acceptanceChecks.map(({ type }) => type))],
        selfCheck: result ? {
            status: result.selfCheck.status, rounds: result.selfCheck.rounds ?? 0,
            ...(result.selfCheck.reason === undefined ? {} : { reason: result.selfCheck.reason }),
        } : null,
        layer1, layer2, layer3: scoreTrace(evidence),
        passed: runOutcome(layer1, layer2),
        tokens: totals?.usage ?? null, cacheHitRatio: cacheHitRatio(totals?.usage),
        turns: totals?.turns ?? 0, toolCalls: totals?.toolCalls ?? 0, stopReason: totals?.stopReason ?? "error",
        repairs: totals?.repairs ?? 0, durationMs, ...(error === undefined ? {} : { error }),
    };
}

async function runCase(testCase, context) {
    const { baseline, cache, repeats } = context;
    const id = testCase.card.id;
    const fixed = testCase.expected.needsHuman ? null :
        await prepareFixedSample(baseline, cache, id, join(DIR, "fixes", `${id}.patch`));
    try {
        const runs = [];
        for (let repeat = 1; repeat <= repeats; repeat++) {
            runs.push(await evalRepeat(testCase, repeat, { ...context, fixed: fixed?.app }));
        }
        return { id, passed: caseOutcome(runs), runs };
    } finally {
        await fixed?.dispose();
    }
}

function selfCheckLabel(report) {
    if (report?.status === "passed" && report.rounds > 1) {
        return "repaired";
    }
    return report?.status ?? "—";
}

function printResults(cases, resultsPath, eventsPath) {
    console.table(cases.flatMap(({ runs }) => runs.map((run) => {
        const checkResult = run.layer2.status ?? (run.layer2.passed ? "pass" : "fail");
        return {
            case: run.case, repeat: run.repeat, plan: run.layer1.passed ? "pass" : "fail",
            checks: typeof run.layer2 === "string" ? run.layer2 : checkResult,
            "check types": run.checkTypes.join(", ") || "—",
            "self-check": selfCheckLabel(run.selfCheck),
            scores: Object.values(run.layer3 ?? {}).map(({ score }) => score.toFixed(2)).join(" / "),
            turns: run.turns, tools: run.toolCalls, tokens: run.tokens?.totalTokens ?? "—",
        };
    })));
    const conclusive = cases.filter(({ passed }) => passed !== null);
    const passed = conclusive.filter((testCase) => testCase.passed).length;
    const inconclusiveRuns = cases.flatMap(({ runs }) => runs).filter((run) => run.passed === null).length;
    console.log(`${passed}/${conclusive.length} conclusive cases passed; ${cases.length - conclusive.length} inconclusive cases, ${inconclusiveRuns} inconclusive runs. Results: ${basename(resultsPath)}; events: ${basename(eventsPath)}`);
}

async function rescoreFile(inputPath, cases) {
    const results = JSON.parse(await readFile(inputPath, "utf8"));
    const { dir, name } = parse(inputPath);
    const outputPath = join(dir, `${name}-rescored.json`);
    await writeFile(outputPath, `${JSON.stringify(rescoreResults(results, cases), null, 4)}\n`, { flag: "wx" });
    console.log(`Rescored Planner eval: ${outputPath}`);
}

async function main() {
    const cases = JSON.parse(await readFile(join(DIR, "cases.json"), "utf8"));
    const { chosen, repeats, noMap, rescore } = selectCases(process.argv.slice(2), cases);
    if (rescore !== undefined) {
        await rescoreFile(rescore, cases);
        return;
    }
    const model = readModelConfig();
    // Fail before preparing the sample if no API key is configured.
    createOpenCodeProvider(model);
    const cache = join(DIR, ".cache");
    const baseline = await prepareSample(cache);
    const timestamp = new Date().toISOString();
    const date = timestamp.slice(0, 10);
    const time = timestamp.slice(11, 16).replace(":", "");
    const name = `${date}-${time}-${PLANNER_VERSION}${noMap ? "-no-map" : ""}`;
    const resultsDir = join(DIR, "results");
    const resultsPath = join(resultsDir, `${name}.json`);
    const eventsPath = join(resultsDir, `${name}.events.jsonl`);
    await mkdir(resultsDir, { recursive: true });
    await writeFile(eventsPath, "", { flag: "wx" });
    const results = [];
    for (const testCase of chosen) {
        results.push(await runCase(testCase, { baseline, cache, repeats, noMap, eventsPath, provider: () => createOpenCodeProvider(model) }));
    }
    await writeFile(resultsPath, `${JSON.stringify({ plannerVersion: PLANNER_VERSION, date, noMap, repeats, cases: results }, null, 4)}\n`, { flag: "wx" });
    printResults(results, resultsPath, eventsPath);
    process.exitCode = results.some(({ passed }) => passed === false) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await main();
    } catch (error) {
        console.error(`Planner eval: ${error.message}`);
        process.exitCode = 1;
    }
}
