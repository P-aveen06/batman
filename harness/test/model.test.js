import assert from "node:assert/strict";
import { test } from "node:test";
import { reportLimits, runReport, telemetry } from "../lib/agent-run.js";
import { createModelProvider, createOpenAIProvider, createOpenCodeProvider, readModelConfig } from "../lib/model.js";

const TEST_KEY = "fake-key-for-testing";

test("creates an OpenCode provider with the default model and headers", () => {
    const provider = createOpenCodeProvider({ apiKey: TEST_KEY });

    assert.equal(provider.id, "opencode-go");
    assert.equal(provider.requestModel, "gpt-6-luna");
    assert.equal(provider.options.baseUrl, "https://opencode.ai/inference/go/v1");
    assert.equal(provider.options.defaultHeaders["User-Agent"], "nightshift-harness/0.1");
    assert.match(provider.options.defaultHeaders["x-opencode-session"], /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
});

test("uses a custom model and both custom headers", () => {
    const provider = createOpenCodeProvider({
        apiKey: ` ${TEST_KEY} `,
        model: "custom-model",
        sessionId: "custom-session",
        userAgent: "custom-client/1.0",
    });

    assert.equal(provider.requestModel, "custom-model");
    assert.equal(provider.options.apiKey, TEST_KEY);
    assert.deepEqual(provider.options.defaultHeaders, {
        "x-opencode-session": "custom-session",
        "User-Agent": "custom-client/1.0",
    });
});

test("rejects empty, whitespace-only, and missing API keys", () => {
    for (const apiKey of ["", " \t\n", undefined]) {
        assert.throws(() => createOpenCodeProvider({ apiKey }), /OPENCODE_API_KEY is required/);
    }
});

test("trims model configuration from the environment", () => {
    assert.deepEqual(readModelConfig({
        OPENCODE_API_KEY: ` ${TEST_KEY} `,
        OPENCODE_MODEL: " custom-model \t",
    }), { provider: "opencode", apiKey: TEST_KEY, model: "custom-model" });
});

test("defaults missing or blank model configuration", () => {
    const expected = { provider: "opencode", apiKey: "", model: "gpt-6-luna" };
    assert.deepEqual(readModelConfig({}), expected);
    assert.deepEqual(readModelConfig({ OPENCODE_API_KEY: " ", OPENCODE_MODEL: " \t" }), expected);
});

const BOTH_KEYS = { OPENCODE_API_KEY: "fake-opencode-key", OPENCODE_MODEL: "opencode-model", OPENAI_API_KEY: ` ${TEST_KEY} ` };

test("MODEL_PROVIDER=openai reads the OpenAI settings only, and OpenCode stays the default when both keys are set", () => {
    assert.deepEqual(readModelConfig(BOTH_KEYS), { provider: "opencode", apiKey: "fake-opencode-key", model: "opencode-model" });
    assert.deepEqual(readModelConfig({ ...BOTH_KEYS, MODEL_PROVIDER: " OpenAI " }), { provider: "openai", apiKey: TEST_KEY, model: "gpt-6-luna" });
    assert.equal(readModelConfig({ MODEL_PROVIDER: "openai", OPENAI_MODEL: " gpt-6.1-terra " }).model, "gpt-6.1-terra");
    assert.throws(() => readModelConfig({ ...BOTH_KEYS, MODEL_PROVIDER: "claude" }), /MODEL_PROVIDER must be opencode or openai/);
});

test("each service gets its own key and address, and a missing OpenAI key is named", () => {
    const openCode = createModelProvider(readModelConfig(BOTH_KEYS));
    assert.deepEqual([openCode.id, openCode.options.apiKey], ["opencode-go", "fake-opencode-key"]);
    const openAI = createModelProvider(readModelConfig({ ...BOTH_KEYS, MODEL_PROVIDER: "openai" }));
    assert.deepEqual([openAI.id, openAI.options.apiKey, openAI.options.baseUrl], ["openai", TEST_KEY, "https://api.openai.com/v1"]);
    assert.throws(() => createOpenAIProvider({ apiKey: " " }), /OPENAI_API_KEY is required/);
});

const TITLE = '{"title":"Done"}';
const REPLY_EVENTS = [
    { type: "response.output_text.delta", delta: TITLE },
    { type: "response.completed", response: {
        id: "resp_1", status: "completed", usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: TITLE }] }],
    } },
];
const TITLE_SCHEMA = { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false };

// Runs one agent the way the harness does, with the provider that the environment names, and returns the request it sent.
async function sentRequest(t, provider) {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, { headers, body }) => {
        requests.push({ url: String(url), headers: new Headers(headers), body: JSON.parse(body) });
        return new Response(REPLY_EVENTS.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
    });
    Object.assign(process.env, { MODEL_PROVIDER: provider, OPENCODE_API_KEY: "fake-opencode-key", OPENAI_API_KEY: "fake-openai-key" });
    const limits = reportLimits(20_000);
    const identity = { id: "example", name: "Example", version: "v1" };
    const result = await runReport({
        identity, instructions: "Reply with JSON only.", input: "Write a title.", output: { schema: TITLE_SCHEMA }, tools: [], limits,
        observe: telemetry(() => {}, limits, { agent: identity.id, version: identity.version }),
    });
    assert.deepEqual(result.value, { title: "Done" });
    assert.equal(requests.length, 1);
    return requests[0];
}

test("OpenAI gets the same request body as OpenCode, at its own address and with its own key", async (t) => {
    const names = ["MODEL_PROVIDER", "OPENCODE_API_KEY", "OPENCODE_MODEL", "OPENAI_API_KEY", "OPENAI_MODEL"];
    const previous = names.map((name) => [name, process.env[name]]);
    t.after(() => {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });
    for (const name of names) delete process.env[name];
    const openCode = await sentRequest(t, "opencode");
    const openAI = await sentRequest(t, "openai");
    assert.equal(openCode.url, "https://opencode.ai/inference/go/v1/responses");
    assert.equal(openAI.url, "https://api.openai.com/v1/responses");
    assert.equal(openCode.headers.get("authorization"), "Bearer fake-opencode-key");
    assert.equal(openAI.headers.get("authorization"), "Bearer fake-openai-key");
    assert.equal(openAI.headers.get("x-opencode-session"), null);
    // No priority tier, 24-hour cache, reasoning summary or JSON format that Omega would add for OpenAI's address.
    assert.deepEqual(openAI.body, openCode.body);
    assert.equal(openAI.body.model, "gpt-6-luna");
});
