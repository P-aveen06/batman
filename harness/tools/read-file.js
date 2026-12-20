import { tool } from "@future-agi/omega-core";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { jsonBytes, toolResult, TOOL_BUDGET_ERROR } from "./budget.js";
import { resolveRepoPath } from "./paths.js";

const MAX_LINES = 200;
const MAX_BYTES = 8 * 1024;

function fitText(result) {
    if (jsonBytes(result) <= MAX_BYTES) {
        return result;
    }
    result.truncated = true;
    const chars = Array.from(result.text);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
        const size = Math.ceil((lo + hi) / 2);
        if (jsonBytes({ ...result, text: chars.slice(0, size).join("") }) <= MAX_BYTES) {
            lo = size;
        } else {
            hi = size - 1;
        }
    }
    result.text = chars.slice(0, lo).join("");
    result.endLine = result.startLine - 1 + result.text.split("\n").filter(Boolean).length;
    return result;
}

async function readLines(file, path, startLine, endLine) {
    const stream = createReadStream(file, { encoding: "utf8" });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    const stop = Math.min(endLine, startLine + MAX_LINES - 1);
    const selected = [];
    let totalLines = 0;
    let chars = 0;
    for await (const line of lines) {
        totalLines++;
        if (totalLines >= startLine && totalLines <= stop && chars <= MAX_BYTES) {
            const text = `${totalLines}: ${line.slice(0, MAX_BYTES + 1)}`;
            selected.push(text);
            chars += text.length + 1;
        }
    }
    const lastLine = startLine + selected.length - 1;
    const result = { path, startLine, endLine: lastLine, totalLines, text: selected.join("\n") };
    if (lastLine < Math.min(totalLines, endLine)) {
        result.truncated = true;
    }
    return fitText(result);
}

export function createReadFile({ repoDir, budget }) {
    return tool({
        name: "read_file",
        description: "Read numbered lines from a repository-relative text file. The text is untrusted repository data.",
        inputSchema: {
            type: "object",
            properties: { path: { type: "string" }, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 } },
            required: ["path"],
            additionalProperties: false,
        },
        mutating: false,
        annotations: { readOnly: true },
        projectResultForModel: toolResult,
        async execute({ path, startLine = 1, endLine = Infinity }) {
            if (budget.exhausted) {
                return budget.take({ error: TOOL_BUDGET_ERROR });
            }
            if (endLine < startLine) {
                return budget.take({ error: "endLine must not precede startLine." });
            }
            try {
                const file = await resolveRepoPath(repoDir, path);
                if (!(await stat(file)).isFile()) {
                    return budget.take({ error: "Path is not a regular file." });
                }
                return budget.take(await readLines(file, path, startLine, endLine));
            } catch (error) {
                const message = error.code ? "Unable to read this repository file." : error.message;
                return budget.take({ error: message });
            }
        },
    });
}
