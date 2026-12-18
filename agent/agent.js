// A minimal Omega agent: one agent, two tools, gpt-6-luna (via an OpenCode Go subscription) deciding what to call.
//
//   1. Put your key in .env (copy .env.example): OPENCODE_API_KEY=...
//   2. npm start                          -> asks the default question
//      npm start -- "Is London warmer than Chennai?"
//      npm run trace                      -> also writes every runtime event to .omega/trace.json

import { randomUUID } from "node:crypto";
import { runAgent, tool, StructuredResponsesProvider } from "@future-agi/omega-core";

// ---------------------------------------------------------------------------
// 1. The model. OpenCode Go is OpenAI-compatible at
//    https://opencode.ai/inference/go/v1. GPT models are native to the
//    Responses API (<baseUrl>/responses), so we build that provider ourselves
//    and hand it to runAgent.
//
//    Go also asks every client for two headers:
//      x-opencode-session  a stable id per conversation (routing + prompt caching)
//      User-Agent          your own client name, not a generic HTTP library's
// ---------------------------------------------------------------------------
const apiKey = process.env.OPENCODE_API_KEY?.trim();
const modelName = process.env.OPENCODE_MODEL?.trim() || "gpt-6-luna";

if (!apiKey) {
    console.error("OPENCODE_API_KEY is not set. Copy .env.example to .env and put your OpenCode Go key in it.");
    process.exit(1);
}

const opencode = new StructuredResponsesProvider({
    id: "opencode-go", // the name the agent spec below refers to
    model: modelName, // sent to OpenCode as the request's `model`
    baseUrl: "https://opencode.ai/inference/go/v1",
    apiKey,
    defaultHeaders: {
        "x-opencode-session": randomUUID(), // one run of this script = one conversation
        "User-Agent": "omega-weather-agent/1.0",
    },
});
const model = `opencode-go (${modelName})`;

// ---------------------------------------------------------------------------
// 2. Tools: plain functions plus a name, a description and an input schema.
//    The model reads the name, description and schema to decide when to call
//    a tool; Omega validates every call against the schema before `execute`.
//    (The forecast data is made up; swap in a real weather API later.)
// ---------------------------------------------------------------------------
const FORECASTS = {
    chennai: { tempC: 31, sky: "humid, scattered showers" },
    bengaluru: { tempC: 24, sky: "partly cloudy" },
    london: { tempC: 6, sky: "drizzle" },
};

const getWeather = tool({
    name: "get_weather",
    description: "Today's forecast for a city, temperature in Celsius.",
    inputSchema: { city: "string" }, // shorthand for a JSON Schema object with a required string
    execute: ({ city }) => FORECASTS[city.toLowerCase()] ?? { error: `no forecast for ${city}` },
});

const celsiusToFahrenheit = tool({
    name: "celsius_to_fahrenheit",
    description: "Convert a Celsius temperature to Fahrenheit.",
    inputSchema: { celsius: { type: "number" } }, // full JSON Schema works too
    execute: ({ celsius }) => ({ fahrenheit: Math.round((celsius * 9) / 5 + 32) }),
});

// ---------------------------------------------------------------------------
// 3. The agent. runAgent() runs the loop:
//    model -> tool calls -> model -> ... -> final answer.
// ---------------------------------------------------------------------------
const question = process.argv.slice(2).join(" ") || "What's the weather in Chennai, in Fahrenheit?";

let result;
try {
    result = await runAgent(
        {
            name: "WeatherBot",
            instructions:
                "You answer weather questions. Use get_weather for each city asked about, and " +
                "celsius_to_fahrenheit when the user wants Fahrenheit. Never guess a temperature. " +
                "Reply in one or two sentences.",
            model: opencode.id,
            tools: [getWeather, celsiusToFahrenheit],
            providerDefaults: false, // never fall back to a billed vendor we didn't ask for
        },
        question,
        { providers: [opencode] },
    );
} catch (err) {
    // e.g. a wrong key: "Anthropic refused the key (401: invalid x-api-key) ..."
    console.error(`Agent failed: ${err.message}`);
    process.exit(1);
}

console.log(`model:    ${model}`);
console.log(`question: ${question}\n`);
for (const call of result.toolResults ?? []) {
    console.log(`tool ${call.name} ok=${call.ok} -> ${typeof call.content === "string" ? call.content : JSON.stringify(call.content)}`);
}
console.log(`\nanswer:   ${result.content}`);
