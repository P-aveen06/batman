import { pause } from "./settings.js";

// SIMULATED: this stands in for the AI model behind the Omega agents. The agents themselves are the real ones: they
// send their real prompts, and Omega checks every answer. Only the answers are written here instead of by a model.
const NO_TOKENS = Object.freeze({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
const TEXT_LIMIT = 300;

// The agents put each input in a block: <card_data>, one line of JSON, </card_data>.
function readBlock(prompt, label) {
    const open = `<${label}_data>\n`;
    const start = prompt.indexOf(open);
    if (start === -1) return undefined;
    return JSON.parse(prompt.slice(start + open.length, prompt.indexOf(`\n</${label}_data>`, start)));
}

const oneLine = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();

export function pageOf({ id, title, description }) {
    const words = title.toLowerCase().match(/[a-z0-9]+/gu) ?? ["page"];
    const slug = [...words.slice(0, 6), String(id).slice(0, 6).toLowerCase()].join("-").slice(0, 60);
    return { file: `pages/${slug}.js`, test: `test/${slug}.test.js`, path: `/pages/${slug}`,
        page: { title: oneLine(title), text: oneLine(description).slice(0, TEXT_LIMIT) || "No description." } };
}

function plan(prompt) {
    const { file, test, path, page } = pageOf(readBlock(prompt, "card"));
    return {
        summary: "SIMULATED plan: add one page with the title and the text of the ticket.",
        kind: "feature",
        rootCause: { file: "server.js", lines: [1, 1], explanation: "Nothing is broken. The page does not exist yet." },
        files: [{ path: file, change: "create", why: "The new page" }, { path: test, change: "create", why: "Its test" }],
        steps: [`Create ${file} with this page: ${JSON.stringify(page)}`, `Create ${test} to check the page`],
        tests: [{ file: test, cases: ["The page has its title and text"] }],
        acceptanceChecks: [{
            id: "AC1", title: "The new page is served", type: "http", purpose: "reproduces",
            steps: [{ method: "GET", path, expect: { status: 200, bodyHas: ["title", "text"] } }],
        }],
        constraints: ["Leave the other pages as they are"], outOfScope: ["Everything else"],
        confidence: "high", needsHuman: { value: false, reason: "" },
    };
}

function handover(prompt) {
    const { steps, files } = readBlock(prompt, "plan");
    return {
        remarks: "SIMULATED note: the app has one new page with the title and the text of the ticket.",
        planSteps: steps.map(({ step }) => ({ step, status: "done", evidence: files[step - 1]?.path ?? "" })),
        risks: [], confidence: "high",
    };
}

const pullText = () => ({
    title: "SIMULATED: add the page from the ticket",
    summary: "The app has one new page with the title and the text of the ticket.",
    changes: ["Adds the page and a test for it"], reviewFocus: ["This is a demo change, so there is nothing to review"],
});

// Each agent is known by a block that only its prompt has. The Gatekeeper is missing: it reads failed gates, and the
// simulated gate always passes.
const ANSWERS = [
    { block: "repo_map", seconds: 5, answer: plan },
    { block: "diff_facts", seconds: 3, answer: handover },
    { block: "handover", seconds: 3, answer: pullText },
];

function promptOf({ messages }) {
    const { content } = messages.findLast(({ role }) => role === "user");
    return typeof content === "string" ? content : content.map(({ text = "" }) => text).join("");
}

export function createSimulatedModel() {
    return {
        id: "simulated-model", requestModel: "SIMULATED", supports: ["text", "tools"], honorsMaxOutputTokens: true,
        hardBudget: { estimateInputTokens: () => 1 }, capabilities: { temperature: { value: "yes", source: "builtin" } },
        async generate(request) {
            const prompt = promptOf(request);
            const match = ANSWERS.find(({ block }) => prompt.includes(`<${block}_data>`));
            if (!match) throw new Error("The simulated model has no answer for this agent");
            await pause(match.seconds);
            return { content: JSON.stringify(match.answer(prompt)), usage: { ...NO_TOKENS } };
        },
    };
}
