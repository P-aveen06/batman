import { evaluateJudge } from "@future-agi/omega-core";
import { isRunnerError, matchesBaseline, runChecks } from "../../harness/lib/checks/index.js";

export function scorePlan(plan, expected) {
    if (!plan) {
        return { passed: false, validJson: false };
    }
    const needsHuman = plan.needsHuman.value === expected.needsHuman;
    if (!expected.file) {
        return { passed: needsHuman, validJson: true, needsHuman };
    }
    const locations = [expected, ...(expected.alternatives ?? [])];
    const files = locations.some(({ file }) => plan.files.some(({ path }) => path === file));
    const rootCause = locations.some(({ file, lines: [lo, hi] }) => {
        if (plan.rootCause?.file !== file) {
            return false;
        }
        const [start, end] = plan.rootCause.lines;
        return start <= end && start <= hi + 3 && end >= lo - 3;
    });
    return { passed: needsHuman && files && rootCause, validJson: true, needsHuman, files, rootCause };
}

export function runOutcome(layer1, layer2) {
    return layer2.passed === null ? null : layer1.passed && (typeof layer2 === "string" || layer2.passed);
}

export function caseOutcome(runs) {
    const outcomes = new Set(runs.map(({ passed }) => passed));
    const withoutFailures = outcomes.has(null) ? null : true;
    return outcomes.has(false) ? false : withoutFailures;
}

export function rescoreResults(results, cases) {
    const expectedById = new Map(cases.map(({ card, expected }) => [card.id, expected]));
    return {
        ...results,
        cases: results.cases.map((testCase) => {
            const expected = expectedById.get(testCase.id);
            if (!expected) {
                throw new Error(`Unknown planner eval case: ${testCase.id}.`);
            }
            const runs = testCase.runs.map((run) => {
                const layer1 = scorePlan(run.plan, expected);
                return { ...run, layer1, passed: runOutcome(layer1, run.layer2) };
            });
            return { ...testCase, runs, passed: caseOutcome(runs) };
        }),
    };
}

export async function scoreChecks(testCase, checks, baseline, fixed) {
    if (testCase.expected.needsHuman) {
        return "skipped (needs human input)";
    }
    if (!checks?.length) {
        return { passed: false, detail: "No valid acceptance checks to run." };
    }
    if (!checks.some(({ purpose }) => purpose === "reproduces")) {
        return { passed: false, detail: "No reproduces check to run." };
    }
    const options = { retryRunnerErrors: true };
    const buggy = await runChecks(checks, baseline, options);
    const corrected = await runChecks(checks, fixed, options);
    if (buggy.some(isRunnerError) || corrected.some(isRunnerError)) {
        return { status: "inconclusive", passed: null, buggy, corrected };
    }
    const passed = checks.every((check, index) => matchesBaseline(check, buggy[index]) && corrected[index].passed);
    return { passed, buggy, corrected };
}

const judges = [
    { kind: "trace.max_turns", params: { max: 5 } },
    { kind: "tool.use_correctness", params: { allowedTools: ["read_file", "search_code"] } },
    { kind: "tool.called", params: { name: "read_file", min: 0, max: 6 } },
];

export function scoreTrace(evidence) {
    if (!evidence) {
        return null;
    }
    return Object.fromEntries(judges.map((judge) => {
        const { score, reason } = evaluateJudge(judge, evidence.output, evidence.traceEvents);
        return [judge.kind, { score, reason }];
    }));
}
