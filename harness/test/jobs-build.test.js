import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelProviderHttpError, OmegaSpendBudgetExceededError, OmegaStructuredOutputError } from "@future-agi/omega-core";
import { CutOffReplyError } from "../agents/planner.js";
import { runLoggedInstall, STEPS } from "../jobs/build.js";
import { LeaseLostError } from "../lib/board-client.js";
import { STEP_RETRY } from "../lib/job-step.js";
import { attachApis, fakeToken, git, markTestsFail, setupJobs, until } from "./fixtures/jobs-support.js";

const branch = "agent/task-42";
const installCmd = "node fixture.cjs install && mkdir -p node_modules && touch node_modules/.installed";
const lock = '{"lockfileVersion":3}\n';
const environment = "## Environment\nDependencies are already installed (node_modules is present). Do not run npm install, npm ci, or any other network command; run the tests with the existing scripts.";
// Secret-shaped values are assembled from parts, so that no literal in this file looks like a credential.
const github = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
const credentialUrl = ["https://user", "pw-example-1@host.example.test/x"].join(":");
const blockedRemarks = "Possible secret in the change: secret.github-token in leak.js:1. Nothing was pushed and the change was removed from the branch.";

async function setupInstalledBuild(t, command = installCmd) {
    const h = await setupJobs(t, { HARNESS_APP_INSTALL_CMD: command });
    const seed = join(h.dir, "seed");
    writeFileSync(join(seed, ".gitignore"), "node_modules/\n");
    writeFileSync(join(seed, "package-lock.json"), lock);
    git(seed, "add", ".gitignore", "package-lock.json");
    git(seed, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "Add fixture lockfile");
    git(seed, "push", h.remote, "main");
    const { bin } = h.config.tirion;
    const fixture = readFileSync(bin, "utf8").replace('brief=${brief%.}\n',
        'brief=${brief%.}\n[ -f node_modules/.installed ]\nprintf \'%s\' "$brief" > "$result.brief"\n');
    writeFileSync(bin, fixture);
    return h;
}

// Adds one shell line to the fake Tirion script, to run after it has read its brief.
function tirionRuns(h, line) {
    const { bin } = h.config.tirion;
    writeFileSync(bin, readFileSync(bin, "utf8").replace("brief=${brief%.}\n", () => `brief=\${brief%.}\n${line}\n`));
}

function tirionBrief(h, step) {
    return readFileSync(join(h.workspace, ".nightshift", `build-1-${step}.json.brief`), "utf8");
}

function buildCommits(h) {
    return git(h.workspace, "log", "origin/main..HEAD", "--format=%s").split("\n");
}

function loseNextResult(h) {
    const result = h.board.result;
    h.board.result = async () => {
        h.board.result = result;
        throw new LeaseLostError();
    };
}

test("build prepares, plans, runs Tirion and checks, then posts redacted Builder remarks", async (t) => {
    const h = await setupInstalledBuild(t);
    // The fake Planner makes one tool call; keep the Planner's limit at 1 so that call still reaches it.
    h.config = { ...h.config, buildLimits: { ...h.config.buildLimits, maxToolCalls: 1 } };
    const realBuilder = h.agents.runBuilder;
    h.agents.runBuilder = (input) => {
        assert.equal(input.plan.summary, "Add feature");
        assert.equal(input.checks.pass, true);
        assert.ok(input.tirionSummary);
        assert.notEqual(input.startCommit, input.headCommit);
        return realBuilder(input);
    };
    await h.dispatch("build");
    assert.deepEqual(h.results, [{ job: "build", outcome: "done", branch,
        remarks: "Builder review: [redacted]", pr_url: undefined, pr_number: undefined, idempotency_key: "card-42:build-1:result-1:done" }]);
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    assert.deepEqual([...h.acceptances.keys()], ["card-42:build-1:02-plan:acceptance_checks"]);
    assert.equal(h.state.readManifest(42, "build-1").startCommit, git(h.workspace, "rev-parse", "origin/main"));
    assert.deepEqual(h.get("build", "tokens"), { planner: 12, builder: 12, tirion: 38 });
    assert.equal(h.get("build", "remarks").remarks, "Builder review: [redacted]");
    const entries = h.entries();
    const complete = entries.filter(({ event }) => event === "step_succeeded");
    assert.deepEqual(complete.map(({ step }) => step), STEPS);
    assert.deepEqual(complete[1].tokens, { in: 9, out: 3, cached: 1, reasoning: 2 });
    assert.deepEqual(complete[2].tokens, { in: 30, out: 8, cached: 0, reasoning: 0 });
    assert.equal(entries.find(({ event }) => event === "model_call").model, "test-model");
    assert.equal(entries.find(({ event }) => event === "tool_call").details.tool, "search_code");
    assert.equal(entries.find(({ event }) => event === "tool_call").details.pattern, "[redacted]");
    assert.deepEqual(entries.filter(({ event }) => event === "limit_hit").map(({ level, details }) => [level, details.limit]), [["warn", "tool_calls"]]);
    assert.equal(entries.filter(({ event }) => event === "tirion_run").length, 1);
    assert.equal(tirionBrief(h, STEPS[2]), `${h.get("build", "plan").brief}\n\n${environment}`);
    assert.ok(!JSON.stringify(await h.state.journalFor(42).list()).includes(fakeToken));
});

test("build gives the Planner and the Builder the build limits", async (t) => {
    const h = await setupInstalledBuild(t);
    const { buildLimits } = h.config;
    const seen = {};
    const { runPlanner, runBuilder } = h.agents;
    h.agents.runPlanner = (input) => {
        seen.planner = input.limits;
        return runPlanner(input);
    };
    h.agents.runBuilder = (input) => {
        seen.builder = input.limits;
        return runBuilder(input);
    };
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.deepEqual(seen, { planner: buildLimits, builder: buildLimits });
});

test("prepare installs once per lockfile in the same workspace", async (t) => {
    const h = await setupInstalledBuild(t, `${installCmd} && printf 'install\\n' >> .nightshift/install-count`);
    h.agents.runPlanner = async () => ({ plan: { needsHuman: { value: true, reason: "Stop before workspace checks" } } });
    const stampFile = join(h.workspace, ".nightshift", "install.sha");
    const countFile = join(h.workspace, ".nightshift", "install-count");
    const modifiedLock = '{"lockfileVersion":3,"packages":{}}\n';

    for (const [attempt, contents, installs] of [[1, lock, 1], [2, lock, 1], [3, modifiedLock, 2]]) {
        h.card.attempt = attempt;
        if (attempt === 3) { writeFileSync(join(h.workspace, "package-lock.json"), contents); git(h.workspace, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-am", "Change lockfile"); }
        await h.dispatch("build");
        assert.equal(h.results.at(-1).remarks, "Stop before workspace checks");
        assert.equal(readFileSync(countFile, "utf8"), "install\n".repeat(installs));
        assert.equal(readFileSync(stampFile, "utf8").trim(), createHash("sha256").update("app-env-v1\0").update(contents).digest("hex"));
    }
    assert.equal(h.entries().filter(({ event, step }) => event === "step_succeeded" && step === STEPS[0]).length, 3);
});

test("build and validation reuse dependencies after Tirion creates private Vitest files", async (t) => {
    const h = await setupInstalledBuild(t, `printf 'install\\n' >> .nightshift/install-count; [ ! -d node_modules/.vitest ] && ${installCmd}`);
    await attachApis(t, h);
    const { bin } = h.config.tirion;
    const fixture = readFileSync(bin, "utf8").replace('[ -f node_modules/.installed ]\n',
        `$&mkdir -m 700 node_modules/.vitest\n(umask 077; printf '%s\\n' fixture > node_modules/.vitest/.vitest-secret-token)\n`);
    writeFileSync(bin, fixture);
    const vitest = join(h.workspace, "node_modules", ".vitest");
    const count = join(h.workspace, ".nightshift", "install-count");

    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 1);
    assert.equal(statSync(vitest).mode & 0o777, 0o700);
    assert.equal(statSync(join(vitest, ".vitest-secret-token")).mode & 0o777, 0o600);
    const records = await h.state.journalFor(42).list({ status: "succeeded" });
    assert.deepEqual(records.find(({ stepId }) => stepId.includes(STEPS[3])).result, { pass: true, failures: "" });
    assert.equal(readFileSync(count, "utf8"), "install\n");

    // The test runs as one user. Removing owner write access makes the preflight
    // reject this directory just as it would when Tirion is a separate user.
    chmodSync(vitest, 0o500);
    try {
        await h.dispatch("validation");
        assert.equal(h.results.at(-1).outcome, "done");
        assert.equal(h.get("validation", "checks").testsPass, true);
        assert.ok(h.get("validation", "checks").checks[0].passed);
        assert.equal(readFileSync(count, "utf8"), "install\n");
    } finally {
        chmodSync(vitest, 0o700);
    }

    // With a changed lockfile and no permissions blocker, the check must reinstall.
    rmSync(vitest, { recursive: true });
    const modifiedLock = '{"lockfileVersion":3,"packages":{}}\n';
    writeFileSync(join(h.workspace, "package-lock.json"), modifiedLock);
    git(h.workspace, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-am", "Change lockfile");
    git(h.workspace, "push", "origin", `HEAD:refs/heads/${branch}`);
    const manifest = h.state.readManifest(42, "validation-1");
    h.state.writeManifest(42, "validation-1", { ...manifest, jobVersion: 0 });
    await h.dispatch("validation");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.equal(h.get("validation", "checks").testsPass, true);
    assert.equal(readFileSync(count, "utf8"), "install\ninstall\n");
    assert.equal(readFileSync(join(h.workspace, ".nightshift", "install.sha"), "utf8").trim(),
        createHash("sha256").update("app-env-v1\0").update(modifiedLock).digest("hex"));
});

test("target app commands use the shared npm cache and strip production flags and secrets", async (t) => {
    const h = await setupInstalledBuild(t, `env >> .nightshift/install-env && ${installCmd}`);
    const inherited = { NODE_ENV: "production", npm_config_omit: "dev", NPM_CONFIG_PRODUCTION: "true", MY_TEST_SECRET: "app-env-test-secret",
        NPM_CONFIG_CACHE: "/home/harness/.npm", npm_config_logs_dir: "/home/harness/.npm/_logs" };
    const original = Object.entries(inherited).map(([name]) => [name, process.env[name]]);
    Object.assign(process.env, inherited);
    t.after(() => {
        for (const [name, value] of original) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });
    h.config.app = {
        ...h.config.app,
        testCmd: "env > .nightshift/test-env; node fixture.cjs test",
        buildCmd: "env > .nightshift/build-env; node fixture.cjs build",
        startCmd: `/bin/sh -c 'env > .nightshift/start-env; exec node fixture.cjs start'`,
    };
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = (input) => {
        // Prepare must install before planning, not leave it to the check worker.
        assert.match(readFileSync(join(h.workspace, ".nightshift/install-env"), "utf8"), /^PATH=/mu);
        return planner(input);
    };
    await h.dispatch("build");
    const dir = join(h.workspace, ".nightshift");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(readFileSync(join(dir, "install-env"), "utf8").match(/^PATH=/gmu).length, 1);
    const legacyHash = createHash("sha256").update(lock).digest("hex");
    writeFileSync(join(dir, "install.sha"), `${legacyHash}\n`);
    h.card.attempt++;
    await h.dispatch("build");
    assert.equal(h.results[1].outcome, "done");
    const cache = join(h.config.dataDir, "npm-cache");
    const logs = join(cache, "_logs");
    // Darwin can strip setgid from directories; the deployed Linux service requires it.
    const mask = process.platform === "darwin" ? 0o777 : 0o2777;
    for (const path of [cache, logs]) assert.equal(statSync(path).mode & mask, 0o2770 & mask);
    for (const command of ["install", "test", "build", "start"]) {
        const env = readFileSync(join(dir, `${command}-env`), "utf8");
        const lines = env.trimEnd().split("\n");
        const invocations = command === "install" ? 2 : 1;
        assert.match(env, /^PATH=/mu);
        assert.equal(lines.filter((line) => line === `npm_config_cache=${cache}`).length, invocations);
        assert.equal(lines.filter((line) => line === `npm_config_logs_dir=${logs}`).length, invocations);
        assert.doesNotMatch(env, /\/home\/harness\/\.npm/u);
        assert.doesNotMatch(env, /^(?:node_env|npm_config_(?:omit|production)|my_test_secret|github_token|sonar_token|harness_token|opencode_api_key|openai_api_key)=/imu);
    }
    assert.equal(readFileSync(join(dir, "install-env"), "utf8").match(/^PATH=/gmu).length, 2);
    assert.equal(process.env.NODE_ENV, "production");
});

test("replayed prepare reinstalls missing node_modules before Tirion runs", async (t) => {
    const h = await setupInstalledBuild(t);
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = async (input) => {
        h.hold = true;
        await until(() => h.entries().some(({ event }) => event === "hold_requested"));
        return planner(input);
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "paused");
    assert.ok(!h.entries().some(({ event }) => event === "tirion_run"));
    assert.ok(existsSync(join(h.workspace, ".nightshift", "install.sha")));
    rmSync(join(h.workspace, "node_modules"), { recursive: true });

    h.hold = false;
    await h.dispatch("build");
    assert.equal(h.results[1].outcome, "done");
    assert.deepEqual(h.entries().filter(({ event }) => event === "step_replayed").map(({ step }) => step), STEPS.slice(0, 2));
    assert.ok(existsSync(join(h.workspace, "node_modules", ".installed")));
    assert.match(tirionBrief(h, STEPS[2]), /Dependencies are already installed/u);
});

test("Build refuses an unwritable workspace file before reinstalling, but ignores dependency symlinks", { skip: process.getuid() === 0 }, async (t) => {
    const h = await setupInstalledBuild(t);
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    const file = join(h.workspace, "node_modules", "readonly");
    writeFileSync(file, "", { mode: 0o440 });
    rmSync(join(h.workspace, ".nightshift", "install.sha"));
    h.card.attempt++;
    await h.dispatch("build");
    assert.deepEqual([h.results.at(-1).outcome, h.results.at(-1).remarks],
        ["failed", `workspace file not group-writable: ${file}; check sudoers umask`]);
    rmSync(file);
    symlinkSync(join(h.dir, "missing-target"), file);
    h.card.attempt++;
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
});

test("install failure fails prepare and keeps command output out of the run log", async (t) => {
    const h = await setupInstalledBuild(t, "echo install-stdout; echo install-stderr >&2; exit 7");
    await h.dispatch("build");
    const message = "Dependency install failed; see .nightshift/install.log";
    assert.deepEqual([h.results[0].outcome, h.results[0].remarks], ["failed", message]);
    const entries = h.entries();
    const failure = entries.find(({ event }) => event === "step_failed");
    assert.deepEqual([failure.step, failure.details.error], [STEPS[0], message]);
    assert.deepEqual(entries.filter(({ event }) => event === "step_started").map(({ step }) => step), [STEPS[0]]);
    assert.doesNotMatch(JSON.stringify(entries), /install-std(?:out|err)/u);
    assert.equal(readFileSync(join(h.workspace, ".nightshift", "install.log"), "utf8"), "install-stdout\ninstall-stderr\n");
    assert.equal(existsSync(join(h.workspace, ".nightshift", "install.sha")), false);
});

test("Planner needs-human and hard errors resolve as failed without launching Tirion", async (t) => {
    const h = await setupJobs(t);
    h.agents.runPlanner = async () => ({ plan: { needsHuman: { value: true, reason: "Clarify requirements" } } });
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "failed");
    assert.equal(h.results[0].remarks, "Clarify requirements");
    assert.deepEqual(h.results[0].blocker, { code: "question", detail: "Clarify requirements", step: STEPS[1] });
    h.card.attempt = 2;
    h.agents.runPlanner = async () => { throw new Error(`model down: ${fakeToken}`); };
    await h.dispatch("build");
    assert.equal(h.results[1].outcome, "failed");
    assert.equal(h.results[1].remarks, "model down: [redacted]");
    assert.deepEqual(h.results[1].blocker, { code: "other", detail: "model down: [redacted]", step: STEPS[1] });
    assert.equal(h.acceptances.size, 0);
    assert.ok(!h.entries().some(({ event }) => event === "tirion_run"));
});

test("failed checks get one fix pass with dependencies restored, failure evidence, and a second check", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config.app = { ...h.config.app, testCmd: "node fixture.cjs test || { rm -rf node_modules; exit 1; }" };
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = (input) => {
        markTestsFail(h);
        return planner(input);
    };
    const builder = h.agents.runBuilder;
    h.agents.runBuilder = (input) => {
        assert.equal(input.checks.pass, true);
        assert.equal(input.tirionSummary.split("\n\n").length, 2);
        return builder(input);
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 2);
    const records = await h.state.journalFor(42).list({ status: "succeeded" });
    const { failures } = records.find(({ stepId }) => stepId.includes(STEPS[3])).result;
    assert.match(failures, /Fixture tests failed/u);
    assert.equal(tirionBrief(h, STEPS[4]), `${h.get("build", "plan").brief}\n\n## Failures to fix\n\n${failures}\n\n${environment}`);
    assert.equal(records.find(({ stepId }) => stepId.includes(STEPS[4])).result.pass, true);
});

test("recovers a Tirion trailer commit left before the success journal write", async (t) => {
    const h = await setupJobs(t);
    let cut = true;
    h.wrapJournal = (journal) => ({
        list: journal.list.bind(journal), get: journal.get.bind(journal),
        async save(record) {
            if (cut && record.status === "succeeded" && record.stepId.includes(STEPS[2])) {
                cut = false;
                throw new Error("Simulated crash before journal write");
            }
            return journal.save(record);
        },
    });
    loseNextResult(h);
    await h.dispatch("build");
    assert.equal(h.results.length, 0);
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 1);
});

test("build version restart resets to the manifest start and writes only the new thread artifacts", async (t) => {
    const h = await setupJobs(t);
    loseNextResult(h);
    await h.dispatch("build");
    assert.equal(h.results.length, 0);
    const manifest = h.state.readManifest(42, "build-1");
    h.state.writeManifest(42, "build-1", { ...manifest, jobVersion: 0 });
    const oldPlan = h.get("build", "plan");
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = async (input) => ({ ...await planner(input), brief: "New thread brief" });
    await h.dispatch("build");
    assert.equal(h.results[0].idempotency_key, "card-42:build-1.r1:result-1:done");
    assert.equal(h.artifacts.latestThread(42, "build", 1), "build-1.r1");
    assert.deepEqual(h.artifacts.read(42, "build-1", "plan"), oldPlan);
    assert.equal(h.get("build", "plan").brief, "New thread brief");
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
});

test("a GitHub token written by Tirion stops the build before the Builder, and the change is removed", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, `printf '%s\\n' '${github}' > leak.js`);
    const builder = h.agents.runBuilder;
    let builderCalls = 0;
    h.agents.runBuilder = (input) => {
        builderCalls++;
        return builder(input);
    };
    await h.dispatch("build");
    assert.deepEqual([h.results[0].outcome, h.results[0].remarks], ["failed", blockedRemarks]);
    assert.deepEqual(h.results[0].blocker, { code: "security_review", detail: blockedRemarks, step: STEPS[5] });
    assert.equal(builderCalls, 0);
    assert.equal(h.get("build", "remarks"), null);
    assert.equal(existsSync(join(h.workspace, "leak.js")), false);
    assert.equal(git(h.workspace, "rev-parse", "HEAD"), git(h.workspace, "rev-parse", "refs/remotes/origin/agent/integration"));
    assert.equal(existsSync(join(h.remote, "refs", "heads", branch)), false);
    for (const record of [h.entries(), h.results, await h.state.journalFor(42).list()]) {
        assert.ok(!JSON.stringify(record).includes(github));
    }
});

test("a token that a later commit removes still stops the build", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, `case "$brief" in *"## Failures to fix"*) rm -f leak.js ;; *) printf '%s\\n' '${github}' > leak.js ;; esac`);
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = (input) => {
        markTestsFail(h);
        return planner(input);
    };
    const builder = h.agents.runBuilder;
    let builderCalls = 0;
    h.agents.runBuilder = (input) => {
        builderCalls++;
        return builder(input);
    };
    await h.dispatch("build");
    assert.deepEqual([h.results[0].outcome, h.results[0].remarks], ["failed", blockedRemarks]);
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 2);
    assert.equal(builderCalls, 0);
    assert.equal(existsSync(join(h.workspace, "leak.js")), false);
    assert.equal(git(h.workspace, "rev-parse", "HEAD"), git(h.workspace, "rev-parse", "refs/remotes/origin/agent/integration"));
});

test("a retry scans a commit that an earlier attempt left on the card branch", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, `printf '%s\\n' '${github}' > leak.js`);
    let failChecks = true;
    h.wrapJournal = (journal) => ({
        list: journal.list.bind(journal), get: journal.get.bind(journal),
        async save(record) {
            if (failChecks && record.status === "succeeded" && record.stepId.includes(STEPS[3])) {
                throw new Error("Simulated failure after the checks");
            }
            return journal.save(record);
        },
    });
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "failed");
    assert.deepEqual(buildCommits(h), ["Implement Nightshift plan"]);
    failChecks = false;
    h.card.attempt = 2;
    await h.dispatch("build");
    assert.deepEqual([h.results[1].outcome, h.results[1].remarks], ["failed", blockedRemarks]);
    assert.equal(git(h.workspace, "rev-parse", "HEAD"), git(h.workspace, "rev-parse", "refs/remotes/origin/agent/integration"));
});

test("a retry on a pushed card branch resets to the pushed commit, not to the integration branch", async (t) => {
    const h = await setupInstalledBuild(t);
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    git(h.workspace, "push", "origin", `HEAD:refs/heads/${branch}`);
    const pushed = git(h.workspace, "rev-parse", "HEAD");
    tirionRuns(h, `printf '%s\\n' '${github}' > leak.js`);
    h.card.attempt = 2;
    await h.dispatch("build");
    assert.deepEqual([h.results[1].outcome, h.results[1].remarks], ["failed", blockedRemarks]);
    assert.equal(git(h.workspace, "rev-parse", "HEAD"), pushed);
    assert.notEqual(pushed, git(h.workspace, "rev-parse", "refs/remotes/origin/agent/integration"));
    assert.equal(git(h.dir, "--git-dir", h.remote, "rev-parse", `refs/heads/${branch}`), pushed);
});

test("a login in a URL is a weak finding: the build finishes and the Builder receives it as a flag", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, `printf '%s\\n' '${credentialUrl}' > link.txt`);
    const builder = h.agents.runBuilder;
    let flags;
    h.agents.runBuilder = (input) => {
        flags = input.secretScan("");
        return builder(input);
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.deepEqual(flags.map(({ rule, file, line, block }) => ({ rule, file, line, block })), [
        { rule: "secret.basic-auth-url", file: "link.txt", line: 1, block: false },
    ]);
});

function installWorkspace(t) {
    const dataDir = mkdtempSync(join(tmpdir(), "build-install-"));
    t.after(() => rmSync(dataDir, { recursive: true, force: true }));
    const workspace = join(dataDir, "workspace");
    mkdirSync(workspace);
    return { workspace, dataDir, log: join(workspace, ".nightshift", "install.log") };
}

test("a dependency install that runs past its limit is stopped and reported at that limit", async (t) => {
    const { workspace, dataDir, log } = installWorkspace(t);
    await assert.rejects(runLoggedInstall("echo started; exec sleep 300", workspace, dataDir, 200),
        { name: "CommandTimeoutError", message: "Dependency install was stopped after 200 ms" });
    assert.equal(readFileSync(log, "utf8"), "started\n");
});

test("a successful dependency install writes its log privately and passes", async (t) => {
    const { workspace, dataDir, log } = installWorkspace(t);
    assert.deepEqual(await runLoggedInstall("echo installed", workspace, dataDir), { pass: true });
    assert.equal(readFileSync(log, "utf8"), "installed\n");
    assert.equal(statSync(log).mode & 0o777, 0o600);
});

test("a failed dependency install fails with a pointer to its log and keeps the output in the log", async (t) => {
    const { workspace, dataDir, log } = installWorkspace(t);
    await assert.rejects(runLoggedInstall("echo registry refused; exit 4", workspace, dataDir),
        { message: "Dependency install failed; see .nightshift/install.log" });
    assert.equal(readFileSync(log, "utf8"), "registry refused\n");
});

test("a dependency install stopped at its limit is a transient failure", async (t) => {
    const { workspace, dataDir } = installWorkspace(t);
    const error = await runLoggedInstall("exec sleep 300", workspace, dataDir, 200).catch((failure) => failure);
    assert.deepEqual({ name: error.name, failureKind: error.failureKind, source: error.source },
        { name: "CommandTimeoutError", failureKind: "transient", source: "npm" });
});

test("a Planner outage is tried again by its step, and the build then finishes", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config = { ...h.config, buildLimits: { ...h.config.buildLimits, maxToolCalls: 1 }, stepRetry: { ...STEP_RETRY, initialIntervalMs: 0, maxIntervalMs: 0 } };
    const planner = h.agents.runPlanner;
    let calls = 0;
    h.agents.runPlanner = (input) => {
        calls += 1;
        if (calls === 1) throw new ModelProviderHttpError("Model provider opencode failed: 503", 503);
        return planner(input);
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(calls, 2);
    const failed = h.entries().filter(({ event }) => event === "step_failed");
    assert.deepEqual(failed.map(({ step, details }) => [step, details.retry]), [["02-plan", true]]);
});

const invalidPlan = () => new OmegaStructuredOutputError({ message: "Structured output failed validation: $ must be object, received array", kind: "validation",
    errors: ["$ must be object, received array"], usage: { inputTokens: 100, outputTokens: 10 } });

// A Planner that calls the frozen checks impossible on every retry, and writes `fresh` when it may plan from scratch.
function impossiblePlanner(h, fresh) {
    const planner = h.agents.runPlanner;
    const inputs = [];
    h.agents.runPlanner = async (input) => {
        inputs.push({ attempt: input.attempt, previous: input.previous });
        const result = await planner(input);
        if (input.attempt > 1) return { ...result, plan: { ...result.plan, needsHuman: { value: true, reason: "AC1 needs an item nothing adds" } } };
        return input.previous === undefined ? result : { ...result, ...fresh, plan: { ...result.plan, ...fresh.plan } };
    };
    return inputs;
}

test("frozen checks that can't pass are replaced once, and the new ones hold for the later attempts and the validation", async (t) => {
    const h = await setupInstalledBuild(t);
    await attachApis(t, h);
    h.config = { ...h.config, buildLimits: { ...h.config.buildLimits, maxToolCalls: 1 } };
    const frozen = [{ ...h.card.acceptance_checks[0], steps: [{ method: "GET", path: "/never", expect: { status: 418 } }] }];
    h.card.acceptance_checks = frozen;
    const replacement = [{ ...frozen[0], steps: [{ method: "GET", path: "/", expect: { status: 200 } }] }];
    const inputs = impossiblePlanner(h, { acceptanceChecks: replacement });
    await h.dispatch("build");
    assert.deepEqual(h.get("build", "plan").replacedChecks, undefined);

    h.card.attempt = 2;
    await h.dispatch("build");
    assert.equal(h.results.at(-1).outcome, "done");
    assert.deepEqual(inputs.map(({ attempt }) => attempt), [1, 2, 1]);
    assert.deepEqual(inputs[1].previous.acceptanceChecks, frozen);
    assert.deepEqual([inputs[2].previous.impossibleChecks, inputs[2].previous.reason], [frozen, "AC1 needs an item nothing adds"]);
    assert.deepEqual(h.get("build", "plan").acceptanceChecks, replacement);
    assert.deepEqual(h.card.acceptance_checks, frozen);
    const replaced = [...h.events.values()].filter(({ kind }) => kind === "checks_replaced");
    assert.deepEqual(replaced.map(({ details }) => details), [{ acceptance_checks: replacement }]);
    assert.ok(h.entries().some(({ event, details }) => event === "recovery" && details?.reason === "impossible_checks"));

    await h.dispatch("validation");
    assert.deepEqual(h.get("validation", "checks").checks.map(({ id, passed }) => [id, passed]), [["AC1", true]]);

    h.card.attempt = 3;
    await h.dispatch("build");
    assert.deepEqual(h.results.at(-1).blocker, { code: "question", detail: "AC1 needs an item nothing adds", step: STEPS[1] });
    assert.deepEqual(inputs.slice(3).map(({ attempt, previous }) => [attempt, previous.acceptanceChecks]), [[3, replacement]]);
});

test("rules without a check are named in the log and on the card, and the card goes on", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config = { ...h.config, buildLimits: { ...h.config.buildLimits, maxToolCalls: 1 } };
    const planner = h.agents.runPlanner;
    const uncheckedRules = [{ rule: "A failed load shows an error", reason: "No check can make a request fail" }];
    h.agents.runPlanner = async (input) => {
        const result = await planner(input);
        return { ...result, plan: { ...result.plan, uncheckedRules } };
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    const named = [...h.events.values()].filter(({ kind }) => kind === "rules_without_check");
    assert.deepEqual(named.map(({ summary, details }) => [summary, details]),
        [["Not checked in the running app, only by unit tests: A failed load shows an error", { rules: uncheckedRules }]]);
    const logged = h.entries().filter(({ details }) => details?.reason === "rules_without_check");
    assert.deepEqual(logged.map(({ level, details }) => [level, details.rules]), [["warn", uncheckedRules]]);
});

test("a retry still asks a person when the plan from scratch needs one too", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config = { ...h.config, buildLimits: { ...h.config.buildLimits, maxToolCalls: 1 } };
    await h.dispatch("build");
    h.card.attempt = 2;
    const inputs = impossiblePlanner(h, { plan: { needsHuman: { value: true, reason: "The card is unclear" } } });
    await h.dispatch("build");
    assert.deepEqual([h.results[1].outcome, h.results[1].remarks, inputs.length], ["failed", "The card is unclear", 2]);
    assert.equal(h.get("build", "plan"), null);
    assert.ok(![...h.events.values()].some(({ kind }) => kind === "checks_replaced"));
});

test("a malformed or cut-off plan is planned again from scratch, up to three plans, and every plan's tokens count", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config = { ...h.config, buildLimits: { ...h.config.buildLimits, maxToolCalls: 1 } };
    const planner = h.agents.runPlanner;
    let calls = 0;
    h.agents.runPlanner = (input) => {
        calls += 1;
        if (calls < 3) {
            input.onEvent({ type: "model_call", agent: "planner", inputTokens: 100, outputTokens: 10 });
            throw calls === 1 ? invalidPlan() : new CutOffReplyError();
        }
        return planner(input);
    };
    await h.dispatch("build");
    assert.deepEqual([h.results[0].outcome, calls], ["done", 3]);
    assert.equal(h.get("build", "tokens").planner, 232);
    const retries = h.entries().filter(({ event, details }) => event === "recovery" && details?.reason === "failed_plan");
    assert.deepEqual(retries.map(({ step, details }) => [step, details.plan]), [["02-plan", 1], ["02-plan", 2]]);
});

test("three invalid plans in a row stop the card with the last error", async (t) => {
    const h = await setupInstalledBuild(t);
    let calls = 0;
    h.agents.runPlanner = () => {
        calls += 1;
        throw invalidPlan();
    };
    await h.dispatch("build");
    assert.deepEqual([h.results[0].outcome, calls], ["failed", 3]);
    assert.match(h.results[0].remarks, /must be object, received array/u);
    assert.equal(h.get("build", "plan"), null);
});

// Sets an environment variable that the fake Tirion reads, for one test.
function setEnv(t, name, value) {
    const previous = process.env[name];
    t.after(() => {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
    });
    process.env[name] = value;
}

const noActions = { read: 0, command: 0, edit: 0, other: 0 };

test("a build reports its Tirion session: a start, an end after the commit, and the summary once the scan passed", async (t) => {
    const h = await setupInstalledBuild(t);
    setEnv(t, "FAKE_TIRION_USD_MICROS", "1250");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(h.sessions.length, 3);
    const [start, end, summary] = h.sessions;
    assert.match(start.session_id, /^nightshift-[\da-f-]{36}$/u);
    const base = { session_id: start.session_id, attempt: 1, purpose: "write", model: h.config.tirion.model, started_at: start.started_at };
    assert.deepEqual(start, base);
    assert.deepEqual(end, {
        ...base, ended_at: end.ended_at, result: "completed", tokens: { input: 30, output: 8 }, estimated_usd: 0.00125,
        actions: noActions, files_changed: 1,
    });
    assert.deepEqual(summary, { ...base, summary: "Fake Tirion finished" });
});

test("a Tirion timeout ends its session as timed_out, and the build fails without a summary", async (t) => {
    const h = await setupInstalledBuild(t);
    setEnv(t, "FAKE_TIRION_MODE", "timed-out");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "failed");
    assert.match(h.results[0].remarks, /timed_out/u);
    assert.deepEqual(h.results[0].blocker, { code: "builder_failed", detail: h.results[0].remarks, step: STEPS[2] });
    assert.equal(h.sessions.length, 2);
    const [start, end] = h.sessions;
    assert.deepEqual(end, {
        session_id: start.session_id, attempt: 1, purpose: "write", model: h.config.tirion.model, started_at: start.started_at,
        ended_at: end.ended_at, result: "timed_out", tokens: { input: 30, output: 8 }, actions: noActions,
    });
});

test("a failed check gets a fix pass, which is reported as a session of its own", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config.app = { ...h.config.app, testCmd: "node fixture.cjs test || { rm -rf node_modules; exit 1; }" };
    const planner = h.agents.runPlanner;
    h.agents.runPlanner = (input) => {
        markTestsFail(h);
        return planner(input);
    };
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.deepEqual(h.sessions.map(({ purpose }) => purpose), ["write", "write", "fix", "fix", "write", "fix"]);
    assert.equal(h.sessions[3].result, "completed");
    assert.equal(h.sessions[3].files_changed, 1);
    assert.equal(h.sessions[5].summary, "Fake Tirion finished");
});

test("a Tirion usage limit waits the card with its own code, and Tirion is not run again at once", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, "FAKE_TIRION_MODE=limit");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "waiting");
    assert.equal(h.results[0].wait.code, "usage_limit");
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 1);
    assert.equal(h.entries().find(({ event }) => event === "wait_started").details.source, "chatgpt");
});

test("a Tirion outage waits the card with code network, and Tirion is not run again at once", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, "FAKE_TIRION_MODE=outage");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "waiting");
    assert.equal(h.results[0].wait.code, "network");
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 1);
});

test("a Planner usage limit fails its step at once, with no retry and no Tirion run", async (t) => {
    const h = await setupInstalledBuild(t);
    h.config = { ...h.config, stepRetry: { ...STEP_RETRY, initialIntervalMs: 0, maxIntervalMs: 0 } };
    h.agents.runPlanner = async () => { throw new ModelProviderHttpError("Model provider opencode failed: 402 payment required", 402); };
    await h.dispatch("build");
    // A usage limit waits the card instead of failing it. The step itself still fails at once, without a retry.
    assert.equal(h.results[0].outcome, "waiting");
    assert.equal(h.results[0].wait.code, "usage_limit");
    const failed = h.entries().filter(({ event }) => event === "step_failed");
    assert.deepEqual(failed.map(({ details }) => details.retry), [undefined]);
    assert.ok(!h.entries().some(({ event }) => event === "tirion_run"));
});

test("a Tirion run that stops incomplete is run once more from a clean reset, and both runs count", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, "[ -f .nightshift/first-run ] || { touch .nightshift/first-run; FAKE_TIRION_MODE=fail; }");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    const entries = h.entries();
    assert.equal(entries.filter(({ event }) => event === "tirion_run").length, 2);
    assert.ok(entries.some(({ event, details }) => event === "recovery" && details?.reason === "tirion_incomplete"));
    const tirion = entries.filter(({ event }) => event === "step_succeeded").find(({ step }) => step === STEPS[2]);
    assert.deepEqual(tirion.tokens, { in: 60, out: 16, cached: 0, reasoning: 0 });
});

test("a Tirion run that stops incomplete twice fails the card, and the failure is not tried again", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, "FAKE_TIRION_MODE=fail");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "failed");
    assert.match(h.results[0].remarks, /Tirion did not complete successfully \(incomplete\)/u);
    assert.equal(h.entries().filter(({ event }) => event === "tirion_run").length, 2);
});

test("a Tirion run that stops incomplete, and the run after it that completes, are two sessions with their own tokens", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, "[ -f .nightshift/first-run ] || { touch .nightshift/first-run; FAKE_TIRION_MODE=fail; }");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(h.sessions.length, 5);
    const [first, firstEnd, second, secondEnd] = h.sessions;
    assert.notEqual(second.session_id, first.session_id);
    assert.equal(firstEnd.result, "failed");
    assert.equal("files_changed" in firstEnd, false);
    assert.equal(secondEnd.result, "completed");
    assert.equal(secondEnd.files_changed, 1);
    assert.deepEqual([firstEnd.tokens, secondEnd.tokens], [{ input: 30, output: 8 }, { input: 30, output: 8 }]);
});

test("a Tirion usage limit ends its session as interrupted, and the card waits", async (t) => {
    const h = await setupInstalledBuild(t);
    setEnv(t, "FAKE_TIRION_MODE", "limit");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "waiting");
    assert.equal(h.sessions.length, 2);
    assert.equal(h.sessions[1].result, "interrupted");
});

test("a secret the scan finds keeps the summary unsent, and the session still ends as completed", async (t) => {
    const h = await setupInstalledBuild(t);
    tirionRuns(h, `printf '%s\\n' '${github}' > leak.js`);
    await h.dispatch("build");
    assert.equal(h.results[0].remarks, blockedRemarks);
    assert.equal(h.sessions.length, 2);
    assert.equal(h.sessions[1].result, "completed");
    assert.equal(h.sessions[1].files_changed, 2);
    assert.equal("summary" in h.sessions[1], false);
});

test("a board error on a session report does not fail the build, and each failed report is one warning", async (t) => {
    const h = await setupInstalledBuild(t);
    h.board.session = async () => { throw new Error("Board HTTP 500"); };
    await h.dispatch("build");
    assert.deepEqual([h.results[0].outcome, h.results[0].remarks], ["done", "Builder review: [redacted]"]);
    const warnings = h.entries().filter(({ event, details }) => event === "recovery" && details?.reason === "session_report_failed");
    assert.deepEqual(warnings.map(({ level }) => level), ["warn", "warn", "warn"]);
});

test("a Tirion run whose stdout is over the limit still ends its session with its action counts", async (t) => {
    const h = await setupInstalledBuild(t);
    setEnv(t, "FAKE_TIRION_MODE", "big-output");
    setEnv(t, "FAKE_TIRION_TOOLS", "shell");
    await h.dispatch("build");
    assert.equal(h.results[0].outcome, "done");
    assert.equal(h.sessions[1].result, "completed");
    assert.deepEqual(h.sessions[1].actions, { read: 0, command: 1, edit: 0, other: 0 });
});

test("a Planner that runs out of tokens three times stops the card as token_limit before Tirion runs", async (t) => {
    const h = await setupJobs(t);
    let calls = 0;
    h.agents.runPlanner = async () => {
        calls += 1;
        throw new OmegaSpendBudgetExceededError({ dimension: "tokens", reason: "Token budget exhausted" });
    };
    await h.dispatch("build");
    assert.deepEqual([h.results[0].outcome, calls], ["failed", 3]);
    assert.deepEqual(h.results[0].blocker, { code: "token_limit", detail: h.results[0].remarks, step: STEPS[1] });
    assert.ok(!h.entries().some(({ event }) => event === "tirion_run"));
});
