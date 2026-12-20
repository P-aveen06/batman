import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const usage = { inputTokens: 120, cacheReadInputTokens: 30, outputTokens: 24, reasoningTokens: 6, totalTokens: 150 };
export const answer = (value) => ({ content: JSON.stringify(value), usage });

export function script(generate, estimateInputTokens = () => 120) {
    return {
        id: "scripted", requestModel: "scripted-model", supports: ["text", "tools"], honorsMaxOutputTokens: true,
        hardBudget: { estimateInputTokens }, capabilities: { temperature: { value: "yes", source: "builtin" } },
        generate,
    };
}

export function captureEvents() {
    const events = [];
    let evidence;
    return { events, onEvent(event, raw) {
        events.push(event);
        evidence = raw ?? evidence;
    }, evidence: () => evidence };
}

export async function gitFixture(t, before, after = {}) {
    const repoDir = await mkdtemp(join(tmpdir(), "report-agent-"));
    t.after(() => rm(repoDir, { recursive: true, force: true }));
    const git = (...args) => execFileSync("/usr/bin/git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
        "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repoDir, encoding: "utf8" }).trim();
    async function commit(files, subject) {
        for (const [name, content] of Object.entries(files)) {
            const path = join(repoDir, name);
            if (content === null) {
                await rm(path);
            } else {
                await mkdir(dirname(path), { recursive: true });
                await writeFile(path, content);
            }
        }
        git("add", "--all");
        git("commit", "--allow-empty", "-qm", subject);
        return git("rev-parse", "HEAD");
    }
    git("init", "-q");
    const startCommit = await commit(before, "Before");
    const headCommit = await commit(after, "After");
    return { repoDir, startCommit, headCommit, git, commit };
}
