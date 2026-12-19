import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenCodeProvider, readModelConfig } from "../lib/model.js";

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
    }), { apiKey: TEST_KEY, model: "custom-model" });
});

test("defaults missing or blank model configuration", () => {
    const expected = { apiKey: "", model: "gpt-6-luna" };
    assert.deepEqual(readModelConfig({}), expected);
    assert.deepEqual(readModelConfig({ OPENCODE_API_KEY: " ", OPENCODE_MODEL: " \t" }), expected);
});
