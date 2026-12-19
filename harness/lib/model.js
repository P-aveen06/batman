import { randomUUID } from "node:crypto";
import { StructuredResponsesProvider } from "@future-agi/omega-core";

const DEFAULT_MODEL = "gpt-6-luna";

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

export function readModelConfig(env = process.env) {
    return {
        apiKey: env.OPENCODE_API_KEY?.trim() ?? "",
        model: env.OPENCODE_MODEL?.trim() || DEFAULT_MODEL,
    };
}
