import { evaluateJudge } from "@future-agi/omega-core";
import { matchesBaseline, runChecks } from "../../harness/lib/checks/index.js";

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
        if (plan.rootCause?.file !== file || !plan.files.some(({ path }) => path === file)) {
            return false;
        }
        const [start, end] = plan.rootCause.lines;
        return start <= end && start <= hi + 3 && end >= lo - 3;
    });
    return { passed: needsHuman && files && rootCause, validJson: true, needsHuman, files, rootCause };
}

export async function scoreChecks(testCase, checks, baseline, fixed) {
    if (testCase.requires === "ui") {
        return "skipped (ui runner not built)";
    }
    if (testCase.expected.needsHuman) {
        return "skipped (needs human input)";
    }
    if (!checks?.length) {
        return { passed: false, detail: "No valid HTTP checks to run." };
    }
    if (!checks.some(({ purpose }) => purpose === "reproduces")) {
        return { passed: false, detail: "No reproduces check to run." };
    }
    const buggy = await runChecks(checks, baseline);
    const corrected = await runChecks(checks, fixed);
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
