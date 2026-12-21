import { acceptanceFeedback, verifyAcceptance } from "@future-agi/omega-core";
import { isFailedCheck } from "./check-status.js";

const command = (label, ok, detail) => ({ kind: "command", label, run: async () => ({ ok, detail }) });

function checkConstraint(check) {
    const { result, detail, error, actual, title, checkId, id } = check;
    const label = [checkId ?? id, title].filter(Boolean).join(": ") || "Acceptance check";
    const evidence = detail ?? error ?? actual;
    return command(label, !isFailedCheck(check) && result !== "uncertain",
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
    const decision = (verdict, usesTry, reason) => ({
        verdict, usesTry, reasons: reason === undefined ? [...acceptance.violations] : [reason], feedback,
    });
    if (!reported) {
        return decision("failed", false, "Sonar did not report an analysis");
    }
    if (acceptance.accepted) {
        return decision("green", false);
    }
    if (findingsResult?.overflow) {
        return decision("needs_you", false, "more than 50 findings");
    }
    if (hotspot) {
        return decision("needs_you", false, "A security hotspot is waiting for review");
    }
    if (fixBrief?.needsHuman?.length > 0) {
        const reasons = fixBrief.needsHuman.map(({ reason }) => reason?.trim()).filter(Boolean);
        return { ...decision("needs_you", false), reasons: reasons.length ? reasons : ["The fix brief requires human input"] };
    }
    if (checks.some(({ result }) => result === "uncertain")) {
        return decision("needs_you", false, "A review check was judged uncertain");
    }
    return decision("red", true);
}

export async function needsFixBrief(input) {
    return !input.findingsResult?.overflow && (await decideValidation(input)).verdict === "red";
}
