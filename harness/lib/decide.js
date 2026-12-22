import { acceptanceFeedback, verifyAcceptance } from "@future-agi/omega-core";
import { isFailedCheck } from "./check-status.js";
import { isSettledGate } from "./sonar-wait.js";

const command = (label, ok, detail) => ({ kind: "command", label, run: async () => ({ ok, detail }) });
const UNSETTLED_GATE = "Sonar analyzed the pull request but has not computed its quality gate. Run the card again.";
const checkPassed = (check) => !isFailedCheck(check) && check.result !== "uncertain";

function checkConstraint(check) {
    const { detail, error, actual, title, checkId, id } = check;
    const label = [checkId ?? id, title].filter(Boolean).join(": ") || "Acceptance check";
    const evidence = detail ?? error ?? actual;
    return command(label, checkPassed(check),
        typeof evidence === "string" ? evidence : JSON.stringify(evidence));
}

export async function decideValidation({ checks = [], testsPass, gate, findingsResult, fixBrief, sonarReported }) {
    const reported = findingsResult != null && sonarReported !== false;
    const hotspot = findingsResult?.hasHiddenHotspots || findingsResult?.findings?.some(({ source }) => source === "hotspot");
    const acceptance = await verifyAcceptance(null, [
        ...checks.map(checkConstraint),
        command("Test suite", testsPass === true, "Tests did not pass"),
        command("Sonar quality gate", reported && gate?.status === "OK", (reported ? gate?.status : null) ?? "Not reported"),
        command("No hotspot waiting", !hotspot, "A security hotspot is waiting for review"),
    ]);
    const feedback = acceptanceFeedback(acceptance);
    // code names the blocker that a card with this verdict shows the person; red has none, because the card retries.
    const decision = (verdict, usesTry, reason, code) => ({
        verdict, usesTry, reasons: reason === undefined ? [...acceptance.violations] : [reason], feedback, code,
    });
    if (!reported) {
        return decision("failed", false, "Sonar did not report an analysis", "sonar_timeout");
    }
    if (acceptance.accepted) {
        return decision("green", false);
    }
    // Sonar has not computed the gate, and nothing else is wrong with the card: it is not red, so it uses no try.
    if (!isSettledGate(gate) && checks.every(checkPassed) && testsPass === true && !hotspot && !findingsResult.overflow) {
        return decision("needs_you", false, UNSETTLED_GATE, "sonar_timeout");
    }
    if (findingsResult?.overflow) {
        return decision("needs_you", false, "more than 50 findings", "too_many_findings");
    }
    if (hotspot) {
        return decision("needs_you", false, "A security hotspot is waiting for review", "security_review");
    }
    if (fixBrief?.needsHuman?.length > 0) {
        const reasons = fixBrief.needsHuman.map(({ reason }) => reason?.trim()).filter(Boolean);
        return { ...decision("needs_you", false, undefined, "question"), reasons: reasons.length ? reasons : ["The fix brief requires human input"] };
    }
    if (checks.some(({ result }) => result === "uncertain")) {
        return decision("needs_you", false, "A review check was judged uncertain", "unsure_check");
    }
    return decision("red", true);
}

export async function needsFixBrief(input) {
    return !input.findingsResult?.overflow && (await decideValidation(input)).verdict === "red";
}
