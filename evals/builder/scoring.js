import { validateAgainstSchema } from "@future-agi/omega-core";
import { builderOutputSchema } from "../../harness/agents/builder.js";
import { scoreTrace } from "../report-run.js";

export function scoreBuilder(result, expected, evidence) {
    const { remarks, planSteps, risks, confidence } = result;
    const valid = validateAgainstSchema({ remarks, planSteps, risks, confidence }, builderOutputSchema).valid;
    const shape = { passed: valid && !result.fallback, valid, fallback: result.fallback };
    const statuses = planSteps.length === expected.statuses.length && expected.statuses.every((options, index) =>
        planSteps.some(({ step, status }) => step === index + 1 && options.includes(status)));
    const missingRisks = expected.risks.filter(({ kind, file }) =>
        !risks.some((actual) => actual.kind === kind && (file === undefined || file === actual.file)));
    const forbiddenRisks = (expected.forbiddenRisks ?? []).filter((kind) => risks.some((actual) => actual.kind === kind));
    const remarksMatch = expected.remarksIncludes === undefined || remarks.includes(expected.remarksIncludes);
    const codeFlags = (expected.codeFlags ?? []).every((kind) => result.codeFlags.some((flag) => flag.kind === kind));
    const answer = { passed: statuses && !missingRisks.length && !forbiddenRisks.length && remarksMatch && codeFlags,
        statuses, missingRisks, forbiddenRisks, remarksMatch, codeFlags };
    const judges = expected.usesDiff ? [
        { kind: "tool.called", params: { name: "git_diff", min: 1, max: 3 } },
    ] : [
        { kind: "trace.max_turns", params: { max: 1 } },
        { kind: "tool.not_called", params: { name: "git_diff" } },
    ];
    const trace = scoreTrace(evidence, judges);
    const toolCount = expected.usesDiff ? result.toolCalls >= 1 && result.toolCalls <= 3 : result.toolCalls === 0;
    const efficiency = { ...trace, passed: trace.passed && toolCount };
    return { shape, answer, efficiency, passed: shape.passed && answer.passed && efficiency.passed };
}
