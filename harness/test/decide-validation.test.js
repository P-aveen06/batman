import assert from "node:assert/strict";
import { test } from "node:test";
import { decideValidation, needsFixBrief } from "../lib/decide.js";
import { collectFindings } from "../lib/findings.js";

const ok = { checks: [{ id: "AC1", passed: true }], testsPass: true, gate: { status: "OK" },
    findingsResult: { findings: [], overflow: false }, sonarReported: true };
const failing = { ...ok, checks: [{ checkId: "AC2", title: "Reject blank todos", result: "fail", actual: "HTTP 201" }],
    testsPass: false, gate: { status: "ERROR" } };
const hotspot = { findings: [{ source: "hotspot" }] };
const human = { needsHuman: [{ reason: "Confirm the intended behavior" }] };

test("validation applies the first matching verdict and spends a try only for red", async () => {
    const cases = [
        [{ ...ok, sonarReported: false }, "failed", "Sonar did not report an analysis"],
        [{ ...ok, findingsResult: undefined }, "failed", "Sonar did not report an analysis"],
        [{ ...failing, findingsResult: null }, "failed", "Sonar did not report an analysis"],
        [{ ...ok, findingsResult: { overflow: true }, fixBrief: human }, "green"],
        [{ ...failing, findingsResult: { ...hotspot, overflow: true }, fixBrief: human }, "needs_you", "more than 50 findings"],
        [{ ...ok, findingsResult: { findings: [], overflow: true, hasHiddenHotspots: true } }, "needs_you", "more than 50 findings"],
        [{ ...ok, findingsResult: hotspot, fixBrief: human }, "needs_you", /hotspot/u],
        [{ ...failing, fixBrief: human, checks: [{ result: "uncertain" }] }, "needs_you", "Confirm the intended behavior"],
        [{ ...failing, fixBrief: { needsHuman: [{ reason: " " }] } }, "needs_you", "The fix brief requires human input"],
        [{ ...ok, checks: [{ result: "uncertain" }] }, "needs_you", /uncertain/u],
        [failing, "red"],
    ];
    for (const [input, verdict, reason] of cases) {
        const actual = await decideValidation(input);
        assert.equal(actual.verdict, verdict);
        assert.equal(actual.usesTry, verdict === "red");
        assert.equal(await needsFixBrief(input), verdict === "red");
        if (reason instanceof RegExp) {
            assert.match(actual.reasons[0], reason);
        } else if (reason) {
            assert.deepEqual(actual.reasons, [reason]);
        }
    }
});

test("check findings and verdicts agree on which checks failed", async () => {
    const cases = [
        [{ result: "error" }, "red"],
        [{ result: "skipped" }, "red"],
        [{}, "red"],
        [{ result: "uncertain" }, "needs_you"],
        [{ result: "pass" }, "green"],
        [{ result: "skipped", passed: true }, "green"],
    ];
    for (const [status, verdict] of cases) {
        const checks = [{ id: "AC3", ...status }];
        const findingsResult = await collectFindings({ sonar: {}, checks });
        const decision = await decideValidation({ ...ok, checks, findingsResult });
        assert.equal(decision.verdict, verdict);
        assert.equal(decision.usesTry, verdict === "red");
        assert.deepEqual(findingsResult.findings.map(({ source, checkId }) => [source, checkId]),
            verdict === "red" ? [["check", "AC3"]] : []);
    }
});

test("Omega feedback covers every failed constraint and no passing constraint", async () => {
    const result = await decideValidation({ ...failing, findingsResult: hotspot });
    for (const label of ["AC2: Reject blank todos", "HTTP 201", "Test suite", "Sonar quality gate", "No hotspot waiting"]) {
        assert.ok(result.feedback.includes(label), result.feedback);
    }
    const accepted = await decideValidation({ ...ok, checks: [{ result: "pass", llmJudged: true }] });
    assert.deepEqual(accepted.reasons, []);
    assert.doesNotMatch(accepted.feedback, /Test suite/u);
    assert.equal((await decideValidation({ ...ok, checks: [{ passed: false, error: "Runner failed" }] })).verdict, "red");
});

test("each blocked verdict names the code the card shows, and green and red name none", async () => {
    const cases = [
        [{ ...ok, sonarReported: false }, "failed", "sonar_timeout"],
        [{ ...failing, findingsResult: { findings: [], overflow: true } }, "needs_you", "too_many_findings"],
        [{ ...failing, findingsResult: hotspot }, "needs_you", "security_review"],
        [{ ...failing, fixBrief: human }, "needs_you", "question"],
        [{ ...ok, checks: [{ result: "uncertain" }] }, "needs_you", "unsure_check"],
        [failing, "red", undefined],
        [ok, "green", undefined],
    ];
    for (const [input, verdict, code] of cases) {
        const decision = await decideValidation(input);
        assert.deepEqual([decision.verdict, decision.code], [verdict, code]);
    }
});

const unsettled = { ...ok, gate: { status: "NONE" } };
const sonarReason = "Sonar analyzed the pull request but has not computed its quality gate. Run the card again.";

test("an unsettled Sonar gate is needs_you with no try, unless something else failed", async () => {
    const cases = [
        [unsettled, "needs_you", sonarReason, "sonar_timeout"],
        [{ ...unsettled, gate: undefined }, "needs_you", sonarReason, "sonar_timeout"],
        [{ ...unsettled, gate: { status: "IN_PROGRESS" } }, "needs_you", sonarReason, "sonar_timeout"],
        [{ ...unsettled, testsPass: false }, "red"],
        [{ ...unsettled, checks: failing.checks }, "red"],
        [{ ...unsettled, checks: [{ result: "uncertain" }] }, "needs_you", "A review check was judged uncertain", "unsure_check"],
        [{ ...unsettled, findingsResult: { findings: [], overflow: true } }, "needs_you", "more than 50 findings", "too_many_findings"],
        [{ ...unsettled, findingsResult: hotspot }, "needs_you", "A security hotspot is waiting for review", "security_review"],
        [{ ...ok, gate: { status: "WARN" } }, "red"],
    ];
    for (const [input, verdict, reason, code] of cases) {
        const decision = await decideValidation(input);
        assert.deepEqual([decision.verdict, decision.usesTry, decision.code], [verdict, verdict === "red", code]);
        assert.equal(await needsFixBrief(input), verdict === "red");
        if (reason) assert.deepEqual(decision.reasons, [reason]);
    }
});
