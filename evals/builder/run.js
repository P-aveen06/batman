import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { BUILDER_VERSION, runBuilder } from "../../harness/agents/builder.js";
import { extractCommit, prepareSampleCheckout } from "../planner/sample.js";
import { reportCli } from "../report-run.js";
import { scoreBuilder } from "./scoring.js";

const exec = promisify(execFile);

export async function prepareBuilderCase(sampleDir, cache, patch, { id, card, plan, checks, tirionSummary }) {
    await mkdir(cache, { recursive: true });
    const repoDir = await mkdtemp(join(cache, `${id}-`));
    const dispose = () => rm(repoDir, { recursive: true, force: true });
    const env = { ...process.env };
    delete env.OPENCODE_API_KEY;
    delete env.OPENAI_API_KEY;
    const git = (...args) => exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Nightshift Eval",
        "-c", "user.email=eval@example.invalid", "-c", "commit.gpgSign=false", ...args], { cwd: repoDir, env });
    try {
        await extractCommit(sampleDir, repoDir);
        await git("init", "-q");
        async function commit(subject) {
            await git("add", "--all");
            await git("commit", "-qm", subject);
            return (await git("rev-parse", "HEAD")).stdout.trim();
        }
        const startCommit = await commit("Sample at adc9976");
        await git("apply", "--", patch);
        const headCommit = await commit(`Apply ${id}`);
        return { input: { card, plan, checks, tirionSummary, repoDir, startCommit, headCommit }, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}

export function runBuilderEval({ onEvent, ...input }) {
    const repairReasons = [];
    return runBuilder({ ...input, onEvent(event, evidence) {
        if (event.type === "builder_repair") {
            repairReasons.push(...event.issues);
        }
        onEvent(event, evidence && { ...evidence, repairReasons });
    } });
}

export function scoreBuilderEval(result, expected, evidence) {
    return { ...scoreBuilder(result, expected, evidence), repairReasons: evidence?.repairReasons ?? [] };
}

await reportCli({
    url: import.meta.url, version: BUILDER_VERSION, run: runBuilderEval, score: scoreBuilderEval,
    async prepare(dir) {
        const cache = join(dir, ".cache");
        const sample = await prepareSampleCheckout(join(dir, "../planner/.cache"));
        return (testCase) => prepareBuilderCase(sample, cache, join(dir, "patches", `${testCase.id}.patch`), testCase);
    },
});
