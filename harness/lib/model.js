import { randomUUID } from "node:crypto";
import { StructuredResponsesProvider } from "@future-agi/omega-core";

// The same model name works with an OpenCode key and with an OpenAI key.
const DEFAULT_MODEL = "gpt-6-luna";
const OPENAI_URL = "https://api.openai.com/v1";

// OpenCode Go is OpenAI-compatible at https://opencode.ai/inference/go/v1.
// GPT models are native to the Responses API (<baseUrl>/responses), so we
// build that provider ourselves and hand it to runAgent.
//
// Go also asks every client for two headers:
//   x-opencode-session  a stable id per conversation (routing + prompt caching)
//   User-Agent          your own client name, not a generic HTTP library's
export function createOpenCodeProvider({
    apiKey,
    model = DEFAULT_MODEL,
    sessionId = randomUUID(),
    userAgent = "nightshift-harness/0.1",
}) {
    const key = apiKey?.trim();
    if (!key) {
        throw new Error("OPENCODE_API_KEY is required. Copy .env.example to .env and add your OpenCode Go key.");
    }

    return new StructuredResponsesProvider({
        id: "opencode-go",
        model,
        baseUrl: "https://opencode.ai/inference/go/v1",
        apiKey: key,
        defaultHeaders: {
            "x-opencode-session": sessionId,
            "User-Agent": userAgent,
        },
    });
}

// OpenAI's own Responses API. For this address Omega can turn on extras by itself: the priority tier (billed above the
// standard rate), longer prompt caching, reasoning summaries and a native JSON format. They are off here, so OpenAI gets
// exactly the request that OpenCode gets.
export function createOpenAIProvider({ apiKey, model = DEFAULT_MODEL }) {
    const key = apiKey?.trim();
    if (!key) {
        throw new Error("OPENAI_API_KEY is required with MODEL_PROVIDER=openai. Add your OpenAI API key to .env.");
    }
    return new StructuredResponsesProvider({
        id: "openai",
        model,
        baseUrl: OPENAI_URL,
        apiKey: key,
        serviceTier: false,
        promptCacheRetention: false,
        reasoningSummary: false,
        nativeStructuredOutput: false,
    });
}

// Each service has its own key and model setting, so a key is never sent to the other service.
const SERVICES = Object.freeze({
    opencode: { key: "OPENCODE_API_KEY", model: "OPENCODE_MODEL", create: createOpenCodeProvider },
    openai: { key: "OPENAI_API_KEY", model: "OPENAI_MODEL", create: createOpenAIProvider },
});

export const isModelProvider = (name) => Object.hasOwn(SERVICES, name);

// Who answers the agents: OpenCode, unless MODEL_PROVIDER names OpenAI.
export function modelProvider(env = process.env) {
    const name = env.MODEL_PROVIDER?.trim().toLowerCase() || "opencode";
    if (!isModelProvider(name)) throw new Error("MODEL_PROVIDER must be opencode or openai");
    return name;
}

export function readModelConfig(env = process.env) {
    const provider = modelProvider(env);
    const names = SERVICES[provider];
    return { provider, apiKey: env[names.key]?.trim() ?? "", model: env[names.model]?.trim() || DEFAULT_MODEL };
}

export function createModelProvider({ provider, apiKey, model } = readModelConfig()) {
    return SERVICES[provider].create({ apiKey, model });
}
