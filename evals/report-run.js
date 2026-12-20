import { evaluateJudge } from "@future-agi/omega-core";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cacheHitRatio } from "../harness/lib/agent-run.js";
import { createOpenCodeProvider, readModelConfig } from "../harness/lib/model.js";

export function scoreTrace(evidence, judges) {
    if (!evidence) {
        return { passed: false, judges: {} };
    }
    const scores = Object.fromEntries(judges.map((judge) => {
        const { score, reason } = evaluateJudge(judge, evidence.output, evidence.traceEvents);
        return [judge.kind, { score, reason }];
    }));
    return { passed: Object.values(scores).every(({ score }) => score === 1), judges: scores };
}

export function chooseRuns(args, cases) {
    const { values } = parseArgs({ args, options: { cases: { type: "string" }, repeats: { type: "string", default: "1" } } });
    const repeats = Number(values.repeats);
    if (!/^\d+$/u.test(values.repeats) || !Number.isSafeInteger(repeats) || repeats < 1) {
        throw new RangeError("--repeats must be a positive integer.");
    }
    const ids = values.cases?.split(",").map((id) => id.trim()) ?? cases.map(({ id }) => id);
    const byId = new Map(cases.map((testCase) => [testCase.id, testCase]));
    return { repeats, chosen: [...new Set(ids)].map((id) => {
        if (!byId.has(id)) {
            throw new Error(`Unknown eval case: ${id}.`);
        }
        return byId.get(id);
    }) };
}

async function repeatCase(testCase, input, repeat, { run, score, provider, eventsPath }) {
    const events = [];
    let trace;
    const started = performance.now();
    const result = await run({ ...input, provider: provider(), onEvent(event, evidence) {
        events.push({ case: testCase.id, repeat, ...event });
        trace = evidence ?? trace;
    } });
    const durationMs = performance.now() - started;
    await appendFile(eventsPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
    const scores = score(result, testCase.expected, trace);
    const { turns, usage, stopReason, repairs } = result;
    return { case: testCase.id, repeat, ...scores, result, turns, toolCalls: result.toolCalls ?? 0, stopReason, repairs,
        tokens: usage, cacheHitRatio: cacheHitRatio(usage), durationMs };
}

function printResults(cases, resultsPath, eventsPath) {
    console.table(cases.flatMap(({ runs }) => runs.map((run) => ({
        case: run.case, repeat: run.repeat, shape: run.shape.passed ? "pass" : "fail", answer: run.answer.passed ? "pass" : "fail",
        efficiency: run.efficiency.passed ? "pass" : "fail", turns: run.turns, tools: run.toolCalls,
        tokens: run.tokens?.totalTokens ?? "—", cache: run.cacheHitRatio?.toFixed(2) ?? "—",
    }))));
    console.log(`${cases.filter(({ passed }) => passed).length}/${cases.length} cases passed. Results: ${basename(resultsPath)}; events: ${basename(eventsPath)}`);
}

export async function reportCli({ url, version, run, score, prepare = async () => (testCase) => ({ input: testCase.input }) }) {
    if (!process.argv[1] || resolve(process.argv[1]) !== fileURLToPath(url)) {
        return;
    }
    const dir = dirname(fileURLToPath(url));
    try {
        const cases = JSON.parse(await readFile(join(dir, "cases.json"), "utf8"));
        const { repeats, chosen } = chooseRuns(process.argv.slice(2), cases);
        const model = readModelConfig();
        const provider = () => createOpenCodeProvider(model);
        provider(); // Fail before extracting a fixture if the key is not configured.
        const prepareCase = await prepare(dir);
        const timestamp = new Date().toISOString();
        const stem = `${timestamp.slice(0, 10)}-${timestamp.slice(11, 16).replace(":", "")}-${version}`;
        const resultsDir = join(dir, "results");
        const resultsPath = join(resultsDir, `${stem}.json`);
        const eventsPath = join(resultsDir, `${stem}.events.jsonl`);
        await mkdir(resultsDir, { recursive: true });
        await writeFile(eventsPath, "", { flag: "wx" });
        const results = [];
        for (const testCase of chosen) {
            const { input, dispose } = await prepareCase(testCase);
            try {
                const runs = [];
                for (let repeat = 1; repeat <= repeats; repeat++) {
                    runs.push(await repeatCase(testCase, input, repeat, { run, score, provider, eventsPath }));
                }
                results.push({ id: testCase.id, passed: runs.every(({ passed }) => passed), runs });
            } finally {
                await dispose?.();
            }
        }
        await writeFile(resultsPath, `${JSON.stringify({ version, timestamp, repeats, cases: results }, null, 4)}\n`, { flag: "wx" });
        printResults(results, resultsPath, eventsPath);
        process.exitCode = results.every(({ passed }) => passed) ? 0 : 1;
    } catch (error) {
        console.error(`${version} eval: ${error.message}`);
        process.exitCode = 1;
    }
}
