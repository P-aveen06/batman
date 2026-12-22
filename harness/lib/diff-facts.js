import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { diffRows, git, readDiff, resolveRange } from "./git-range.js";

const dependencyKeys = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies",
    "bundledDependencies", "bundleDependencies", "peerDependenciesMeta", "overrides"];

function parseNumstat(text) {
    const entries = text.split("\0");
    const stats = [];
    for (let i = 0; i < entries.length - 1; i++) {
        const [, added, deleted, path] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(entries[i]);
        // With -z a rename/copy has an empty pathname field, then source and destination.
        const previous = path || entries[++i];
        const file = path || entries[++i];
        stats.push({ file, previous, added: Number(added) || 0, deleted: Number(deleted) || 0 });
    }
    return stats;
}

async function trackedLines(repoDir, start) {
    try {
        const counts = await git(repoDir, ["grep", "-z", "-c", "-I", "-e", "", start, "--"]);
        return Array.from(counts.matchAll(/\0(\d+)\n/gu), ([, count]) => Number(count)).reduce((total, count) => total + count, 0);
    } catch (error) {
        if (error.code !== 1) {
            throw error;
        }
        return 0;
    }
}

async function packageAt(repoDir, commit, path) {
    if (posix.basename(path) !== "package.json") {
        return {};
    }
    const entries = await git(repoDir, ["ls-tree", commit, "--", path]);
    if (!entries.startsWith("100")) {
        return {};
    }
    const content = await git(repoDir, ["show", `${commit}:${path}`]);
    try {
        return JSON.parse(content) ?? {};
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        return {};
    }
}

async function packageChanges(repoDir, { start, head }, { file, previous }) {
    if (![file, previous].some((path) => posix.basename(path) === "package.json")) {
        return {};
    }
    const [before, after] = await Promise.all([packageAt(repoDir, start, previous), packageAt(repoDir, head, file)]);
    return {
        dependency: dependencyKeys.some((key) => !isDeepStrictEqual(before[key], after[key])),
        scripts: !isDeepStrictEqual(before.scripts, after.scripts),
    };
}

function isConfig(file) {
    const name = posix.basename(file);
    return file.startsWith(".github/") || ["sonar-project.properties", ".nvmrc"].includes(name) ||
        name.startsWith("eslint.config.") || name.includes(".config.");
}

function isTestFile(file) {
    return file.split("/").slice(0, -1).some((part) => part === "test" || part === "__tests__") ||
        /\.test\..+/u.test(posix.basename(file));
}

function flags({ dependencyChange, deletedRatio, configChanged, outsidePlan }, checks, findings) {
    const codeFlags = [];
    if (dependencyChange) {
        codeFlags.push({ kind: "new_dependency", detail: "Dependency sections or a package lockfile changed." });
    }
    if (deletedRatio > 0.30) {
        codeFlags.push({ kind: "large_deletion", detail: `${(deletedRatio * 100).toFixed(1)}% of baseline text lines deleted.` });
    }
    if (configChanged.length) {
        codeFlags.push({ kind: "config_change", detail: configChanged.join(", ") });
    }
    if (checks?.pass === false) {
        codeFlags.push({ kind: "checks_failing", detail: checks.failures || "Checks failed." });
    }
    if (outsidePlan.length) {
        codeFlags.push({ kind: "outside_plan_files", detail: outsidePlan.join(", ") });
    }
    for (const { rule, file, line } of findings) {
        const detail = file ? `${rule} in ${file}:${line}` : `${rule} at diff line ${line}`;
        codeFlags.push({ kind: "secret_like", detail });
    }
    return codeFlags;
}

export async function collectDiffFacts({ repoDir, startCommit, headCommit, planFiles, checks, secretScan }) {
    const commits = await resolveRange(repoDir, startCommit, headCommit);
    const [numstat, diff, baselineLines] = await Promise.all([
        git(repoDir, ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", commits.range, "--"]),
        readDiff(repoDir, commits.range),
        trackedLines(repoDir, commits.start),
    ]);
    const entries = parseNumstat(numstat);
    const packages = await Promise.all(entries.map((entry) => packageChanges(repoDir, commits, entry)));
    const diffStat = entries.map(({ file, added, deleted }) => ({ file, added, deleted }));
    const planned = new Set(planFiles);
    const diffLines = diffRows(diff).length;
    const facts = {
        diffStat, diffLines, inlineDiff: diffLines <= 250 ? diff : null,
        outsidePlan: entries.filter(({ file }) => !planned.has(file)).map(({ file }) => file),
        testFilesTouched: entries.filter(({ file, previous }) => isTestFile(file) || isTestFile(previous)).map(({ file }) => file),
        deletedRatio: baselineLines ? diffStat.reduce((count, { deleted }) => count + deleted, 0) / baselineLines : 0,
        dependencyChange: packages.some(({ dependency }) => dependency) || entries.some(({ file, previous }) =>
            [file, previous].some((path) => posix.basename(path) === "package-lock.json")),
        configChanged: entries.filter(({ file, previous }, index) => packages[index].scripts || isConfig(file) || isConfig(previous)).map(({ file }) => file),
        secretScan: secretScan ? "configured" : "not_configured",
    };
    const findings = secretScan ? await secretScan(diff) : [];
    return { ...facts, codeFlags: flags(facts, checks, findings) };
}
