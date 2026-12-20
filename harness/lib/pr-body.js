import { isFailedCheck } from "./check-status.js";
import { sanitizeText } from "./sanitize.js";

const markdownEscapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

function plain(text) {
    // Prose is not a Markdown template: a model cannot add headings, table rows, or raw HTML.
    return sanitizeText(String(text)).replace(/\s+/gu, " ").trim()
        .replace(/[&<>\\`*_{}[\]|#!~]/gu, (char) => markdownEscapes[char] ?? `\\${char}`)
        .replace(/^(?:[-+]|\d+[.)])(?= )/u, (mark) => `${mark.slice(0, -1)}\\${mark.at(-1)}`);
}

function link(label, raw) {
    if (raw) {
        try {
            const url = new URL(raw);
            if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) {
                return `[${label}](<${url.href}>)`;
            }
        } catch {
            // Missing or malformed URLs leave the readable label, not a broken link.
        }
    }
    return label;
}

function list(items) {
    return items.length ? items.map((item) => `- ${plain(item)}`).join("\n") : "None.";
}

export function renderPrBody({ summary, changes, reviewFocus }, facts) {
    const checks = facts.checks.map((check) => {
        const { id, title, result, llmJudged } = check;
        const status = isFailedCheck(check) ? "fail" : "pass";
        return `| ${plain(id)} | ${plain(title)} | ${result === "uncertain" ? result : status} | ${llmJudged ? "LLM-judged" : "—"} |`;
    });
    const tokens = Object.entries(facts.tokensByAgent).map(([agent, count]) => `- ${plain(agent)}: ${plain(count)}`);
    return [
        `## What changed\n\n${plain(summary)}`,
        `## Changes\n\n${list(changes)}`,
        `## Where to look\n\n${list(reviewFocus)}`,
        ["## Acceptance checks\n", "| ID | Title | Result | Judging |", "| --- | --- | --- | --- |", ...checks].join("\n"),
        `## Quality gate\n\n${link(plain(facts.gate.status), facts.gate.url)}`,
        ["## Run\n", `- Card: ${link("View card", facts.cardUrl)}`, `- Attempts used: ${plain(facts.attemptsUsed)}`,
            "- Tokens per agent:", ...(tokens.length ? tokens.map((row) => `  ${row}`) : ["  - Not recorded."])].join("\n"),
        "Opened by Nightshift. Agents never merge.",
    ].join("\n\n");
}
