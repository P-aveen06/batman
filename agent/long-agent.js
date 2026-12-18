// A long-running, stoppable, resumable Omega agent (~10 minutes by default).
//
//   node long-agent.mjs            start, or resume where it stopped
//   Ctrl+C                         stop it at any moment (even mid-step)
//   node long-agent.mjs status     show what the journal says is done / pending
//   node long-agent.mjs reset      wipe the journal and start over next time
//
//   STEP_SECONDS=2 node long-agent.mjs   same thing, but fast (default 30 s/step -> 20 steps = 10 min)
//
// How it works: the job is a durable-task "epoch" of 21 steps. Steps 1-20 each run the
// WeatherBot agent on one city; step 21 writes the report. Omega journals every step to
// .omega/journal.jsonl ("started" before it runs, "succeeded" after). When you run it again
// with the same taskId + epochId, steps that already succeeded are replayed from the journal
// (their handler is NOT called again), and the run carries on from the first unfinished step.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
    FileOmegaDurableTaskJournalStore,
    planOmegaDurableTaskRecovery,
    runAgent,
    runOmegaDurableTaskEpoch,
    tool,
} from "@future-agi/omega-core";

const STEP_SECONDS = Number(process.env.STEP_SECONDS ?? 30);
const TASK_ID = "weather-survey";
const EPOCH_ID = "epoch-1";
const DIR = ".omega";
const JOURNAL_FILE = `${DIR}/journal.jsonl`;
const PID_FILE = `${DIR}/agent.pid`;

const CITIES = [
    "Chennai", "Bengaluru", "Mumbai", "Delhi", "Kolkata", "Hyderabad", "Pune", "Jaipur", "Kochi", "Goa",
    "London", "Paris", "Berlin", "Madrid", "Rome", "Tokyo", "Seoul", "Sydney", "Toronto", "Dubai",
];

// ---------------------------------------------------------------------------
// The agent itself: same shape as agent.mjs (two tools + a keyless scripted model).
// Set OMEGA_MODEL=vendor:model (plus that vendor's API key) to use a real LLM instead.
// ---------------------------------------------------------------------------
function fakeForecast(city) {
    let h = 0;
    for (const ch of city.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const skies = ["sunny", "partly cloudy", "overcast", "light rain", "thunderstorms", "haze"];
    return { tempC: 2 + (h % 34), sky: skies[h % skies.length] };
}

const getWeather = tool({
    name: "get_weather",
    description: "Today's forecast for a city, temperature in Celsius.",
    inputSchema: { city: "string" },
    execute: ({ city }) => fakeForecast(city),
});

const celsiusToFahrenheit = tool({
    name: "celsius_to_fahrenheit",
    description: "Convert a Celsius temperature to Fahrenheit.",
    inputSchema: { celsius: { type: "number" } },
    execute: ({ celsius }) => ({ fahrenheit: Math.round((celsius * 9) / 5 + 32) }),
});

const scriptedModel = {
    id: "scripted",
    supports: ["text", "tools"],
    async generate(request) {
        const results = request.messages
            .filter((m) => m.role === "tool")
            .map((m) => JSON.parse(typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
        const question = String(request.messages.find((m) => m.role === "user")?.content ?? "");
        const city = /in ([A-Za-z]+)/.exec(question)?.[1] ?? "Chennai";
        if (results.length === 0) {
            return { content: "", toolCalls: [{ id: "c1", name: "get_weather", arguments: { city } }] };
        }
        if (results.length === 1) {
            return { content: "", toolCalls: [{ id: "c2", name: "celsius_to_fahrenheit", arguments: { celsius: results[0].tempC } }] };
        }
        return { content: `${city}: ${results[0].sky}, ${results[0].tempC}°C (${results[1].fahrenheit}°F).` };
    },
};

const liveModel = process.env.OMEGA_MODEL;
async function askWeatherBot(city) {
    const out = await runAgent(
        {
            name: "WeatherBot",
            instructions:
                "Call get_weather for the city, then celsius_to_fahrenheit. Reply in one sentence: city, sky, °C and °F.",
            model: liveModel ?? "scripted",
            tools: [getWeather, celsiusToFahrenheit],
            providerDefaults: false,
        },
        `What's the weather in ${city}, in Fahrenheit?`,
        liveModel ? {} : { providers: [scriptedModel] },
    );
    return String(out.content);
}

// ---------------------------------------------------------------------------
// The durable job: one "activity" step per city, then a "compute" step for the report.
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toLocaleTimeString();

const cityStepId = (i) => `city-${String(i + 1).padStart(2, "0")}-${CITIES[i].toLowerCase()}`;
const steps = [
    ...CITIES.map((city, i) => ({
        stepId: cityStepId(i),
        stepKind: "activity", // a side effect: once it succeeds it is replayed, never re-run
        input: { city },
        handler: async ({ sequence }) => {
            process.stdout.write(`[${stamp()}] ▶ step ${sequence}/${CITIES.length + 1} ${city}: working`);
            // Simulate slow work (a real agent would be calling an LLM, browsing, etc.)
            for (let s = 0; s < STEP_SECONDS; s++) {
                await sleep(1000);
                process.stdout.write(".");
            }
            const answer = await askWeatherBot(city);
            process.stdout.write(` done\n           ${answer}\n`);
            return { result: { city, answer, finishedAt: new Date().toISOString(), pid: process.pid } };
        },
    })),
    {
        stepId: "report",
        stepKind: "compute", // pure: re-run every time, must give the same result
        handler: ({ priorResults }) => {
            const lines = CITIES.map((_, i) => priorResults[cityStepId(i)]?.answer ?? "(missing)");
            return { result: { cities: lines.length, report: lines } };
        },
    },
];
const expectedStepIds = steps.map((s) => s.stepId);

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
mkdirSync(DIR, { recursive: true });
const journal = new FileOmegaDurableTaskJournalStore(JOURNAL_FILE);
const command = process.argv[2] ?? "run";

const plan = () => planOmegaDurableTaskRecovery({ taskId: TASK_ID, epochId: EPOCH_ID, journal, expectedStepIds, staleAfterMs: 0 });

function isAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

if (command === "reset") {
    rmSync(DIR, { recursive: true, force: true });
    console.log("Journal wiped. The next run starts from step 1.");
    process.exit(0);
}

if (command === "status") {
    const p = await plan();
    console.log(`decision:  ${p.decision}`);
    console.log(`completed: ${p.completedStepIds.length}/${expectedStepIds.length} ${p.completedStepIds.join(", ")}`);
    console.log(`started but unfinished (interrupted): ${p.startedStepIds.join(", ") || "none"}`);
    console.log(`next step: ${p.nextStepId ?? "none"}`);
    process.exit(0);
}

// --- run / resume ---
if (existsSync(PID_FILE)) {
    const oldPid = Number(readFileSync(PID_FILE, "utf8"));
    if (isAlive(oldPid)) {
        console.error(`Another run (pid ${oldPid}) is still going. Stop it first.`);
        process.exit(1);
    }
}
writeFileSync(PID_FILE, String(process.pid));

const before = await plan();
const done = before.completedStepIds.length;
// A step that was "started" when we were killed has a live claim in the journal. The pid check
// above proved its driver is gone, so it is safe to take that step over and run it again.
const takeOverStepIds = before.startedStepIds;

if (done === 0 && takeOverStepIds.length === 0) {
    console.log(`[${stamp()}] Starting fresh: ${CITIES.length} cities × ${STEP_SECONDS}s ≈ ${Math.round((CITIES.length * STEP_SECONDS) / 60)} min. Ctrl+C to stop anytime.\n`);
} else {
    console.log(`[${stamp()}] RESUMING: ${done}/${expectedStepIds.length} steps already in the journal will be replayed, not re-run.`);
    if (takeOverStepIds.length) console.log(`           Interrupted mid-step last time: ${takeOverStepIds.join(", ")} → running it again.`);
    console.log();
}

let stopping = false;
process.on("SIGINT", () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log(`\n\n[${stamp()}] ■ Stopped. Progress is saved in ${JOURNAL_FILE}. Run the same command again to resume.`);
    rmSync(PID_FILE, { force: true });
    process.exit(130);
});

const started = Date.now();
const receipt = await runOmegaDurableTaskEpoch({
    taskId: TASK_ID,
    epochId: EPOCH_ID,
    steps,
    journal,
    takeOverStepIds,
    claimLeaseMs: (STEP_SECONDS + 60) * 1000, // must exceed the longest step
});
rmSync(PID_FILE, { force: true });

const ranNow = receipt.steps.filter((s) => s.status === "succeeded" && !s.replayed).length;
console.log(`\n[${stamp()}] Epoch ${receipt.status}. ${receipt.counts.replayed} steps replayed from the journal, ${ranNow} ran in this session (${Math.round((Date.now() - started) / 1000)}s).`);
if (receipt.status === "succeeded") {
    console.log("\nREPORT");
    for (const line of receipt.steps.at(-1).result.report) console.log(`  - ${line}`);
} else {
    for (const s of receipt.steps.filter((s) => s.status === "failed")) console.log(`  failed: ${s.stepId}: ${s.error}`);
}
