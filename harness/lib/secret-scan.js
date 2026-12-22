import { scanSecretsAndPii } from "@future-agi/omega-core";
import { SONAR_TOKEN } from "./config.js";

// Weak rules become flags for the Builder. Every other rule, and every known credential, stops the build.
const WEAK_RULES = new Set(["secret.assigned-value", "secret.basic-auth-url"]);
const MIN_KNOWN_SECRET = 8;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u;
const FILE_HEADER = /^\+\+\+ "?b\/(.+?)"?\t?$/u;

// The added rows of a patch, with their file and new-file line. A hunk's count covers the rows of the new file,
// so a row that starts with "+++ " inside a hunk is added text, not a file header.
function addedRows(patch) {
    const rows = [];
    let file;
    let line = 0;
    let left = 0;
    for (const row of patch.split("\n")) {
        const header = HUNK_HEADER.exec(row);
        if (left > 0 && (row.startsWith("+") || row.startsWith(" "))) {
            if (row.startsWith("+")) rows.push({ file, line, text: row.slice(1) });
            line += 1;
            left -= 1;
        } else if (header) {
            line = Number(header[1]);
            left = Number(header[2] ?? 1);
        } else if (row.startsWith("+++ ")) {
            file = FILE_HEADER.exec(row)?.[1];
        }
    }
    return rows;
}

// Consecutive added rows of one file form a block, so a key that spans several rows is scanned whole.
function blocksOf(rows) {
    const blocks = [];
    for (const { file, line, text } of rows) {
        const last = blocks.at(-1);
        if (last && last.file === file && last.line + last.lines.length === line) last.lines.push(text);
        else blocks.push({ file, line, lines: [text] });
    }
    return blocks;
}

// The number of line breaks before `offset`, so the line of a match is its block's first line plus this.
function lineBefore(text, offset) {
    return text.slice(0, offset).split("\n").length - 1;
}

function occurrences(text, value) {
    const found = [];
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) found.push(at);
    return found;
}

// The rule and offset of each match in one block of text.
function matches(text, known) {
    const omega = scanSecretsAndPii(text)
        .filter(({ class: kind }) => kind === "secret")
        .map(({ detector, span }) => [detector, span.start]);
    const sonar = [...text.matchAll(SONAR_TOKEN)].map(({ index }) => ["secret.sonar-token", index]);
    const harness = known.flatMap((value) => occurrences(text, value).map((at) => ["secret.harness-credential", at]));
    return [...omega, ...sonar, ...harness];
}

// Returns a function from a patch to findings { rule, file, line, block }. A finding never carries the matched text.
export function createSecretScan(secrets = []) {
    const known = [...new Set(secrets.filter((value) => typeof value === "string" && value.length >= MIN_KNOWN_SECRET))];
    return (patch) => {
        const findings = new Map();
        for (const { file, line, lines } of blocksOf(addedRows(patch))) {
            const text = lines.join("\n");
            for (const [rule, offset] of matches(text, known)) {
                const found = { rule, file, line: line + lineBefore(text, offset), block: !WEAK_RULES.has(rule) };
                findings.set(JSON.stringify([rule, file, found.line]), found);
            }
        }
        return [...findings.values()];
    };
}
