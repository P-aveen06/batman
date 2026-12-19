// BannerBot: an Omega agent that turns .omega/trace.json + .omega/journal.jsonl into the
// README insights banner (assets/omega-banner.svg), with gpt-6-luna (OpenCode Go) as its model.
//
//   npm run banner                    (reads OPENCODE_API_KEY from .env)
//   node banner-agent.js [assets/omega-banner.svg]   (the only allowed output path)
//
// How the work is split:
//   - read_trace_insights (tool)  computes every number from the .omega files. Numbers are never
//                                 left to the model, so the banner cannot show a made-up figure.
//                                 It returns aggregates only: no ids, prompts, answers or file contents.
//   - the model                   reads those numbers and decides the one-line insight.
//   - render_banner (tool)        validates that line and draws the SVG.
// If there is no key, or the agent fails or never renders, the banner is still drawn with a
// plain-text insight, so the workflow never fails because of the model.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, normalize } from "node:path";
import { runAgent, tool, StructuredResponsesProvider } from "@future-agi/omega-core";

// The banner can only be written to a fixed, known path. The command-line argument is untrusted,
// so it is only compared against this allowlist and never used as a path itself.
const ALLOWED_OUTPUTS = ["assets/omega-banner.svg"];

function pickOutPath(arg) {
    if (!arg) return ALLOWED_OUTPUTS[0];
    const wanted = normalize(arg);
    for (const allowed of ALLOWED_OUTPUTS) {
        if (wanted === allowed) return allowed; // the constant from the list, not the argument
    }
    console.error(`Refusing to write banner to "${arg}": allowed outputs are ${ALLOWED_OUTPUTS.join(", ")}.`);
    process.exit(1);
}

const OUT = pickOutPath(process.argv[2]);
const TRACE_FILE = ".omega/trace.json";
const JOURNAL_FILE = ".omega/journal.jsonl";
const MAX_INSIGHT = 118; // what fits on one line of the banner

// Strip leading and trailing quote characters in linear time (a regex like /["'`]+$/ backtracks).
const QUOTES = new Set(['"', "'", "`"]);
function trimQuotes(text) {
    let start = 0;
    let end = text.length;
    while (start < end && QUOTES.has(text[start])) start++;
    while (end > start && QUOTES.has(text[end - 1])) end--;
    return text.slice(start, end);
}
const AGENT_TIMEOUT_MS = 90_000;

if (!existsSync(TRACE_FILE)) {
    console.log(`No ${TRACE_FILE}; nothing to render.`);
    process.exit(0);
}

// ---------------------------------------------------------------------------
// 1. Insights from the .omega files (plain code, no model involved)
// ---------------------------------------------------------------------------
const ms = (s) => Date.parse(s);
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const fmtDur = (d) => (d >= 60000 ? `${Math.floor(d / 60000)}m ${Math.round((d % 60000) / 1000)}s` : `${(d / 1000).toFixed(1)}s`);

function readInsights() {
    const trace = JSON.parse(readFileSync(TRACE_FILE, "utf8"));
    const journal = existsSync(JOURNAL_FILE)
        ? readFileSync(JOURNAL_FILE, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [];

    const ofKind = (k) => trace.filter((e) => e.kind === k);
    const runs = ofKind("run.started")
        .map((s) => {
            const f = ofKind("run.finished").find((e) => e.runId === s.runId);
            return f ? ms(f.timestamp) - ms(s.timestamp) : null;
        })
        .filter((d) => d != null);
    const responded = ofKind("model.responded");
    const ttfts = responded.map((e) => e.data.timeToFirstChunkMs).filter((v) => v > 0);
    const tokIn = responded.reduce((a, e) => a + (e.data.usage?.inputTokens ?? 0), 0);
    const tokOut = responded.reduce((a, e) => a + (e.data.usage?.outputTokens ?? 0), 0);
    const toolsDone = ofKind("tool.finished");
    const toolsOk = toolsDone.filter((e) => e.data.ok).length;
    const contract = ofKind("agent.contract.evaluated").at(-1)?.data.contract;

    // Durable journal: "started" record(s) per step (one per claim; a takeover is a new claim) + a final record.
    const steps = new Map();
    for (const r of journal) {
        const s = steps.get(r.stepId) ?? { id: r.stepId, first: null, start: null, end: null, status: "started", takeover: false };
        const at = ms(r.metadata?.claim?.at ?? r.updatedAt ?? r.createdAt);
        if (r.status === "started") {
            s.first ??= at;
            s.start = at;
            if (r.metadata?.claim?.takesOver) s.takeover = true;
        } else {
            s.status = r.status;
            s.end = ms(r.result?.finishedAt ?? r.updatedAt ?? r.createdAt);
        }
        steps.set(r.stepId, s);
    }
    const stepList = [...steps.values()];
    const durs = stepList.map((s) => (s.end && s.start ? s.end - s.start : 0));
    const jTimes = journal.map((r) => ms(r.updatedAt ?? r.createdAt));

    const summary = {
        agent: ofKind("run.started")[0]?.data.agentName ?? "Agent",
        model: ofKind("model.requested")[0]?.data.requestModel ?? "unknown",
        provider: ofKind("model.requested")[0]?.data.providerId ?? "",
        traceEvents: trace.length,
        runs: runs.length,
        avgRunSeconds: +(avg(runs) / 1000).toFixed(1),
        modelCalls: responded.length,
        avgTimeToFirstTokenMs: Math.round(avg(ttfts)),
        tokensIn: tokIn,
        tokensOut: tokOut,
        toolCalls: toolsDone.length,
        toolCallsOk: toolsOk,
        contractStatus: contract?.status ?? "unknown",
        contractIssues: (contract?.issues ?? []).map((i) => ({ severity: i.severity, code: i.code, message: i.message })),
        durableTask: journal[0]?.taskId ?? null,
        durableSteps: stepList.length,
        stepsSucceeded: stepList.filter((s) => s.status === "succeeded").length,
        stepsFailed: stepList.filter((s) => s.status !== "succeeded" && s.status !== "started").length,
        stepsUnfinished: stepList.filter((s) => s.status === "started").length,
        crashesResumed: stepList.filter((s) => s.takeover).length,
        downtimeSeconds: Math.round(stepList.reduce((a, s) => a + (s.takeover ? s.start - s.first : 0), 0) / 1000),
        avgStepSeconds: +(avg(durs.filter((d) => d > 0)) / 1000).toFixed(1),
        taskSpanSeconds: jTimes.length ? Math.round((Math.max(...jTimes) - Math.min(...jTimes)) / 1000) : 0,
        lastEventAt: trace.at(-1)?.timestamp ?? null,
    };
    // Per-step bars for the chart; drawn by render_banner, never sent to the model.
    const bars = stepList.map((s, i) => ({ id: s.id, ms: durs[i], status: s.status, takeover: s.takeover }));
    return { summary, bars };
}

function fallbackInsight(s) {
    const issue = s.contractIssues[0];
    return [
        `${s.stepsSucceeded}/${s.durableSteps} steps done`,
        s.crashesResumed ? `${s.crashesResumed} crash auto-resumed after ${fmtDur(s.downtimeSeconds * 1000)}` : "no crashes",
        issue ? `contract ${s.contractStatus} (${issue.code})` : `contract ${s.contractStatus}`,
    ].join(" · ") + ".";
}

// ---------------------------------------------------------------------------
// 2. The banner (light theme SVG)
// ---------------------------------------------------------------------------
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const num = (v) => v.toLocaleString("en-US");
const C = {
    text: "#1f2328", muted: "#59636e", faint: "#818b98", border: "#d0d7de", card: "#ffffff",
    green: "#1a7f37", amber: "#bf8700", red: "#cf222e", blue: "#0969da", purple: "#8250df",
};

function renderSvg({ summary: s, bars }, insight, insightBy) {
    const W = 1200, H = 400;
    const font = `-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif`;
    const mono = `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;
    const updated = s.lastEventAt ? s.lastEventAt.slice(0, 16).replace("T", " ") + " UTC" : "n/a";

    const pill = (rightX, y, text, fg) => {
        const w = text.length * 8.4 + 28;
        return { w, svg: `<g transform="translate(${rightX - w},${y})"><rect width="${w}" height="30" rx="15" fill="${fg}" fill-opacity=".08" stroke="${fg}" stroke-opacity=".45"/><circle cx="15" cy="15" r="4.5" fill="${fg}"/><text x="26" y="20" font-size="14" font-weight="600" fill="${fg}">${esc(text)}</text></g>` };
    };
    const statusColor = { healthy: C.green, degraded: C.amber, failed: C.red }[s.contractStatus] ?? C.muted;
    const p1 = pill(W - 40, 36, `contract ${s.contractStatus}`, statusColor);
    const allOk = s.stepsSucceeded === s.durableSteps;
    const p2 = pill(W - 52 - p1.w, 36, `${s.stepsSucceeded}/${s.durableSteps} steps ok`, allOk ? C.green : C.red);

    const tiles = [
        ["RUNS", num(s.runs), `avg ${fmtDur(s.avgRunSeconds * 1000)} / run`],
        ["MODEL CALLS", num(s.modelCalls), `TTFT avg ${s.avgTimeToFirstTokenMs} ms`],
        ["TOOL CALLS", num(s.toolCalls), `${s.toolCalls ? Math.round((s.toolCallsOk / s.toolCalls) * 100) : 0}% succeeded`],
        ["TOKENS", num(s.tokensIn + s.tokensOut), `${num(s.tokensIn)} in · ${num(s.tokensOut)} out`],
    ];
    const tw = (W - 80 - 3 * 16) / 4;
    const tileSvg = tiles
        .map(([label, value, sub], i) => `<g transform="translate(${40 + i * (tw + 16)},96)"><rect width="${tw}" height="104" rx="12" fill="${C.card}" stroke="${C.border}"/>
  <text x="20" y="30" font-size="13" letter-spacing="1.2" font-weight="600" fill="${C.muted}">${label}</text>
  <text x="20" y="70" font-size="34" font-weight="700" fill="${C.text}">${esc(value)}</text>
  <text x="20" y="92" font-size="14" fill="${C.muted}">${esc(sub)}</text></g>`)
        .join("\n");

    // step-duration chart: one bar per durable step
    const cx = 470, cy = 222, cw = W - 40 - cx, ch = 82, top = 36;
    const maxD = Math.max(...bars.map((b) => b.ms), 1);
    const slot = (cw - 24) / Math.max(bars.length, 1);
    const barSvg = bars
        .map((b, i) => {
            const h = Math.max(3, (b.ms / maxD) * (ch - top - 10));
            const fill = b.status === "succeeded" ? (b.takeover ? C.amber : C.blue) : b.status === "started" ? C.faint : C.red;
            return `<rect x="${(cx + 12 + i * slot + 2).toFixed(1)}" y="${(cy + ch - 10 - h).toFixed(1)}" width="${Math.max(slot - 4, 1).toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}"><title>${esc(b.id)}: ${fmtDur(b.ms)}</title></rect>`;
        })
        .join("");

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${font}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f3f6fa"/></linearGradient>
  <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${C.purple}"/><stop offset="1" stop-color="${C.blue}"/></linearGradient>
</defs>
<rect width="${W}" height="${H}" rx="18" fill="url(#bg)" stroke="${C.border}"/>
<rect x="0" y="0" width="${W}" height="4" rx="2" fill="url(#accent)"/>

<text x="40" y="44" font-size="13" letter-spacing="2" font-weight="700" fill="${C.purple}">Ω OMEGA TRACE AND LOG INSIGHTS</text>
<text x="40" y="76" font-size="26" font-weight="700" fill="${C.text}">${esc(s.agent)}</text>
<text x="${40 + s.agent.length * 15.5 + 14}" y="76" font-size="15" fill="${C.muted}" font-family="${mono}">${esc(s.model)} via ${esc(s.provider)} · ${num(s.traceEvents)} trace events</text>
${p2.svg}
${p1.svg}

${tileSvg}

<g transform="translate(40,${cy})"><rect width="${cx - 56}" height="${ch}" rx="12" fill="${C.card}" stroke="${C.border}"/>
  <text x="20" y="28" font-size="13" letter-spacing="1.2" font-weight="600" fill="${C.muted}">DURABLE TASK</text>
  <text x="20" y="56" font-size="20" font-weight="700" fill="${C.text}" font-family="${mono}">${esc(s.durableTask ?? "none")}</text>
  <text x="20" y="74" font-size="14" fill="${C.muted}">${s.durableSteps} steps · ${fmtDur(s.taskSpanSeconds * 1000)} · ${s.crashesResumed} resumed</text>
</g>
<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="12" fill="${C.card}" stroke="${C.border}"/>
<text x="${cx + 16}" y="${cy + 24}" font-size="13" letter-spacing="1.2" font-weight="600" fill="${C.muted}">STEP DURATION</text>
<g font-size="12" fill="${C.muted}"><circle cx="${W - 250}" cy="${cy + 20}" r="4" fill="${C.blue}"/><text x="${W - 240}" y="${cy + 24}">ok</text><circle cx="${W - 205}" cy="${cy + 20}" r="4" fill="${C.amber}"/><text x="${W - 195}" y="${cy + 24}">resumed</text><circle cx="${W - 125}" cy="${cy + 20}" r="4" fill="${C.red}"/><text x="${W - 115}" y="${cy + 24}">failed</text></g>
${barSvg}

<g transform="translate(40,${cy + ch + 18})"><rect width="${W - 80}" height="40" rx="10" fill="${C.purple}" fill-opacity=".08" stroke="${C.purple}" stroke-opacity=".35"/>
  <text x="18" y="26" font-size="15" fill="${C.purple}"><tspan font-weight="700">✦ Insight </tspan><tspan fill="${C.text}">${esc(insight)}</tspan></text></g>

<text x="40" y="${H - 14}" font-size="12" fill="${C.faint}">Updated ${esc(updated)} · generated from .omega/trace.json + journal.jsonl${insightBy ? ` · insight by ${esc(insightBy)}` : ""}</text>
</svg>
`;
}

function writeBanner(insights, insight, insightBy) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, renderSvg(insights, insight, insightBy));
}

// ---------------------------------------------------------------------------
// 3. Tools the agent can call
// ---------------------------------------------------------------------------
const insights = readInsights();
const modelName = process.env.OPENCODE_MODEL?.trim() || "gpt-6-luna";
let rendered = null; // the insight render_banner accepted, if any

const readTraceInsights = tool({
    name: "read_trace_insights",
    description:
        "Aggregated insights from the latest Omega trace and durable-task journal: runs, model calls, latency, " +
        "tokens, tool calls, contract status and issues, durable steps, crashes resumed and downtime.",
    inputSchema: {},
    execute: () => insights.summary,
});

const renderBanner = tool({
    name: "render_banner",
    description:
        `Draw the README banner with your one-line insight. The insight must be one plain sentence of at most ${MAX_INSIGHT} ` +
        "characters, using only numbers from read_trace_insights. All other numbers on the banner are filled in for you.",
    inputSchema: { insight: "string" },
    execute: ({ insight }) => {
        const line = trimQuotes(String(insight).replace(/\s+/g, " ")).trim();
        if (line.length < 20) return { ok: false, error: "Insight is too short; write one full sentence." };
        if (line.length > MAX_INSIGHT) return { ok: false, error: `Insight is ${line.length} characters; shorten it to ${MAX_INSIGHT} or fewer.` };
        writeBanner(insights, line, modelName);
        rendered = line;
        return { ok: true, path: OUT };
    },
});

// ---------------------------------------------------------------------------
// 4. The agent
// ---------------------------------------------------------------------------
const apiKey = process.env.OPENCODE_API_KEY?.trim();
if (apiKey) {
    const opencode = new StructuredResponsesProvider({
        id: "opencode-go",
        model: modelName,
        baseUrl: "https://opencode.ai/inference/go/v1",
        apiKey,
        defaultHeaders: {
            "x-opencode-session": randomUUID(), // OpenCode Go refuses requests without one
            "User-Agent": "omega-banner-agent/1.0",
        },
    });
    try {
        const started = Date.now();
        await runAgent(
            {
                name: "BannerBot",
                instructions:
                    "You maintain the insights banner in a project's README. First call read_trace_insights. " +
                    "Then write ONE plain sentence (no quotes, emoji or markdown) that leads with the most useful finding " +
                    "for a reader of the README: a risk, a failure or regression, or a notable strength, with the real numbers. " +
                    "Never invent or estimate a number. Call render_banner with that sentence; if it returns an error, fix the " +
                    "sentence and call it again. When render_banner returns ok, reply with just: done.",
                model: opencode.id,
                tools: [readTraceInsights, renderBanner],
                providerDefaults: false, // never fall back to a billed vendor we didn't ask for
                maxTurns: 6,
            },
            "Refresh the README banner from the latest trace.",
            { providers: [opencode], run: { signal: AbortSignal.timeout(AGENT_TIMEOUT_MS) } },
        );
        console.log(`BannerBot finished in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (err) {
        console.log(`BannerBot failed (${err.message}); using the fallback insight.`);
    }
} else {
    console.log("OPENCODE_API_KEY not set; using the fallback insight.");
}

if (rendered) {
    console.log(`Wrote ${OUT}\nInsight (${modelName}): ${rendered}`);
} else {
    const line = fallbackInsight(insights.summary);
    writeBanner(insights, line, null);
    console.log(`Wrote ${OUT}\nInsight (fallback): ${line}`);
}
