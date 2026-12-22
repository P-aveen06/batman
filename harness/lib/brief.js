import { describeUiStep } from "./checks/ui-runner.js";

const RULES = [
    "- No git writes.",
    "- No new dependencies unless the card asks for them.",
    "- Keep existing tests passing. Do not edit or delete them to make them pass.",
    "- Code must pass `npm run lint`.",
].join("\n");

const items = (values) => values.length ? values.map((value) => `- ${value}`).join("\n") : "None.";

export function renderBrief(plan, card, attempt) {
    const cause = plan.rootCause;
    const rootCause = cause ? `\`${cause.file}:${cause.lines.join("-")}\` — ${cause.explanation}` : "Not identified.";
    const checks = (plan.acceptanceChecks ?? []).map((check) => {
        const steps = check.steps.map((step) => {
            const description = check.type === "ui" ? describeUiStep(step) : `\`${JSON.stringify(step)}\``;
            return `    - ${description}`;
        }).join("\n");
        return `${check.id}: ${check.title} (${check.type}, ${check.purpose})\n${steps}`;
    });
    const repeats = checks.some((check) => check.includes("{{repeat:"))
        ? "\n\nIn a check, `{{repeat:a:501}}` stands for the letter a 501 times. The app gets the full text, never the braces." : "";
    const needsHuman = plan.needsHuman.value ? `\n\nNeeds human input: ${plan.needsHuman.reason}` : "";
    const files = plan.files.map(({ path, change, why }) => `\`${path}\` (${change}) — ${why}`);
    const steps = plan.steps.map((step, index) => `${index + 1}. ${step}`).join("\n");
    const tests = plan.tests.map(({ file, cases }) => `\`${file}\` — ${cases.join("; ")}`);
    const unchecked = (plan.uncheckedRules ?? []).map(({ rule, reason }) => `${rule} (${reason})`);
    const uncheckedSection = unchecked.length ? [`## Rules without an acceptance check (cover each one with a unit test)\n${items(unchecked)}`] : [];
    return [
        `# ${card.id}: ${card.title} (attempt ${attempt})`,
        `## Goal\n${plan.summary}${needsHuman}`,
        `## Root cause\n${rootCause}`,
        `## Files\n${items(files)}`,
        `## Steps\n${steps}`,
        `## Tests to add\n${items(tests)}`,
        `## Acceptance checks (read-only, the harness runs them)\n${items(checks)}${repeats}`,
        ...uncheckedSection,
        `## Constraints\n${items(plan.constraints)}`,
        `## Out of scope\n${items(plan.outOfScope)}`,
        `## Rules\n${RULES}`,
        "",
    ].join("\n\n");
}
