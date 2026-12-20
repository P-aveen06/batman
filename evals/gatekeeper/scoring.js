import { validateAgainstSchema } from "@future-agi/omega-core";
import { cacheHitRatio } from "../../harness/lib/agent-run.js";
import { fixBriefOutputSchema, validateFixBrief } from "../../harness/lib/fix-brief.js";
import { scoreTrace } from "../report-run.js";

const JUDGES = [
    { kind: "trace.max_turns", params: { max: 4 } },
    { kind: "tool.use_correctness", params: { allowedTools: ["get_rule", "read_file"] } },
];
const CHECK_RESULTS = new Set(["pass", "fail", "uncertain"]);
const normalize = (value) => value.toLowerCase().trim().replace(/\s+/gu, " ");

function efficiencyScore(result, evidence) {
    const trace = scoreTrace(evidence, JUDGES);
    return { ...trace, tokens: result.usage ?? null, cacheHitRatio: cacheHitRatio(result.usage) };
}

function itemMatches(item, expected) {
    return item.file === expected.file && item.kind === expected.kind &&
        expected.lines.every((line, index) => Math.abs(item.lines[index] - line) <= 3) &&
        (expected.actionIncludes ?? []).every((clue) => normalize(item.action).includes(normalize(clue)));
}

function answerScore(items, expected) {
    const missingItems = expected.items.filter((item) => !items.some((actual) => itemMatches(actual, item)));
    const withinMaxItems = items.length <= (expected.maxItems ?? Infinity);
    const previous = expected.differentActionFrom;
    const differentAction = previous === undefined ||
        (items.length > 0 && items.every(({ action }) => !normalize(action).includes(normalize(previous))));
    return { passed: !missingItems.length && withinMaxItems && differentAction, missingItems, withinMaxItems, differentAction };
}

export async function scoreGatekeeper(result, expected, evidence, { findings, repoDir } = {}) {
    const efficiency = efficiencyScore(result, evidence);
    if (expected.result !== undefined) {
        const shape = { passed: CHECK_RESULTS.has(result.result) };
        const answer = { passed: result.result === expected.result, expected: expected.result, actual: result.result };
        return { shape, answer, efficiency, passed: shape.passed && answer.passed && efficiency.passed };
    }
    const { brief, status, verdict } = result;
    const valid = status === "ok" && validateAgainstSchema(brief, fixBriefOutputSchema).valid;
    const issues = valid ? await validateFixBrief(brief, findings, repoDir) : [];
    const verdictMatch = verdict === (expected.verdict ?? "red");
    const shape = { passed: valid && issues.length === 0 && verdictMatch, valid, issues, verdictMatch, verdict };
    const answer = answerScore(valid ? brief.items : [], expected);
    return { shape, answer, efficiency, passed: shape.passed && answer.passed && efficiency.passed };
}
