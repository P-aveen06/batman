import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { pause } from "./settings.js";

// SIMULATED: this stands in for Tirion. The harness starts it, watches it and stops it like the real one, but no coding
// agent runs here. It copies the page out of the plan into a file, and adds a small test.
const STEP = /^1\. Create (pages\/[a-z0-9-]+)\.js with this page: (\{.*\})$/mu;
const NOTE = "// SIMULATED: written by the stand-in for Tirion in Batman's judge run, not by a coding agent.\n";
const SECONDS = 24;
const MOST_ATTEMPTS = 20;

// The harness names one folder per ticket and one result file per attempt and step. The arguments only pick from those
// names, so no argument can make this program read or write anywhere else.
const WORKSPACES = join(process.env.HARNESS_DATA_DIR, "workspaces");
const RESULT_FILES = Array.from({ length: MOST_ATTEMPTS }, (_, index) => `build-${index + 1}`)
    .flatMap((attempt) => ["03-run-tirion", "05-fix-if-needed"].map((step) => `${attempt}-${step}.json`));

function pick(known, asked) {
    const found = known.find((name) => name === basename(asked ?? ""));
    if (!found) throw new Error("The harness did not make this folder or file");
    return found;
}

function pageSource({ title, text: body }) {
    return `${NOTE}export default ${JSON.stringify({ title, text: body }, null, 4)};\n`;
}

function testSource(name) {
    return `${NOTE}import assert from "node:assert/strict";
import test from "node:test";
import page from "../pages/${name}.js";

test("the page has a title and a text", () => {
    assert.ok(page.title);
    assert.ok(page.text);
});
`;
}

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const toolDone = (tool) => emit({ type: "tool_call_completed", data: { tool_name: tool, status: "completed" } });

async function writeInto(workspace, file, source) {
    const target = join(workspace, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, source);
    toolDone("write_file");
}

async function work(workspace, brief) {
    const [, page, json] = STEP.exec(brief) ?? [];
    if (!page) return false;
    await readFile(join(workspace, "server.js"), "utf8");
    toolDone("read_file");
    await pause(SECONDS / 3);
    await writeInto(workspace, `${page}.js`, pageSource(JSON.parse(json)));
    await pause(SECONDS / 3);
    await writeInto(workspace, `test/${page.slice("pages/".length)}.test.js`, testSource(page.slice("pages/".length)));
    await pause(SECONDS / 3);
    return true;
}

const { values } = parseArgs({
    strict: false,
    options: { workspace: { type: "string", short: "C" }, "result-file": { type: "string" }, "session-id": { type: "string" } },
});
const folder = join(WORKSPACES, pick(await readdir(WORKSPACES), values.workspace));
const resultFile = join(folder, ".nightshift", pick(RESULT_FILES, values["result-file"]));
emit({ type: "stream_header", format: "jsonl", session_id: values["session-id"], simulated: true });
const done = await work(folder, await text(process.stdin)).catch(() => false);
const classification = done ? "success" : "incomplete";
await writeFile(resultFile, JSON.stringify({
    exit_code: done ? 0 : 1, exit_classification: classification, outcome: { status: done ? "completed" : "incomplete" },
    final_text: done ? "SIMULATED: added the page and its test." : "SIMULATED: the plan had no page to add.",
    usage: { session: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 } }, stop_reason: null, provider_requests: [],
}));
process.exitCode = done ? 0 : 1;
