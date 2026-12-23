import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createDispatcher } from "../../dispatcher.js";
import { JOBS } from "../../jobs/index.js";
import { createArtifacts } from "../../lib/artifacts.js";
import { readHarnessConfig, subprocessEnv } from "../../lib/config.js";
import { createRunLog } from "../../lib/run-log.js";
import { createState } from "../../lib/state.js";

const secretNames = ["SONAR_TOKEN", "OPENCODE_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "HARNESS_TOKEN", "NIGHTSHIFT_GIT_TOKEN"];
const credentials = Object.fromEntries(secretNames.map((name) => [name, `fake-job-secret-${name.toLowerCase()}`]));
const secrets = Object.values(credentials);
export const check = { id: "AC1", title: "App is ready", purpose: "reproduces", type: "http", steps: [{ method: "GET", path: "/", expect: { status: 200 } }] };
export const review = { id: "AC2", title: "Review implementation", type: "review", text: "Confirm the feature was created." };
export const usage = { inputTokens: 9, outputTokens: 3, cacheReadInputTokens: 1, reasoningTokens: 2 };
export const eventUsage = (onEvent, agent) => onEvent({ type: "model_call", agent, turn: 1, model: "test-model", durationMs: 12, ...usage });
export const fakeToken = credentials.GITHUB_TOKEN;

const gitBin = process.env.PATH.split(delimiter).map((dir) => resolve(dir, "git")).find((file) => existsSync(file));

export function git(cwd, ...args) {
    const env = Object.fromEntries(Object.entries(subprocessEnv()).filter(([key]) => !key.startsWith("GIT_")));
    return execFileSync(gitBin, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fixtureApp() {
    return `const { createServer } = require('node:http');
const { existsSync } = require('node:fs');
for (const name of ${JSON.stringify(secretNames)}) {
    if (process.env[name]) throw new Error('Credential reached an app subprocess');
}
if (process.argv[2] === 'start') createServer((_req, res) => res.end('OK')).listen(process.env.PORT, '127.0.0.1');
if (process.argv[2] === 'test' && existsSync('.nightshift/test-must-fail')) {
    console.error('Fixture tests failed');
    if (!existsSync('.nightshift/test-permanent-failure')) require('node:fs').unlinkSync('.nightshift/test-must-fail');
    process.exitCode = 1;
}
`;
}

function bareRemote(dir) {
    const remote = join(dir, "remote.git");
    const seed = join(dir, "seed");
    git(dir, "init", "--bare", "--initial-branch=main", remote);
    git(dir, "init", "--initial-branch=main", seed);
    writeFileSync(join(seed, "fixture.cjs"), fixtureApp());
    writeFileSync(join(seed, "package.json"), JSON.stringify({ private: true, scripts: { test: "node fixture.cjs test" } }));
    git(seed, "add", "-A");
    git(seed, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "Initial fixture");
    git(seed, "push", remote, "main");
    return remote;
}

function fakeAgents() {
    return {
        async runPlanner({ onEvent, card, previous }) {
            eventUsage(onEvent, "planner");
            onEvent({ type: "tool_call", agent: "planner", tool: "search_code", resultBytes: 200, pattern: fakeToken });
            const acceptanceChecks = previous?.acceptanceChecks ?? card.acceptance_checks;
            return { plan: { summary: "Add feature", needsHuman: { value: false }, steps: [], files: [] },
                brief: "Add the requested feature", acceptanceChecks, usage, toolCalls: 1 };
        },
        async runBuilder({ onEvent }) {
            eventUsage(onEvent, "builder");
            return { remarks: `Builder review: ${fakeToken}`, diffFacts: { diffStat: [] }, usage };
        },
        async runFixBrief({ onEvent }) {
            eventUsage(onEvent, "gatekeeper");
            return { status: "ok", brief: { needsHuman: [] }, markdown: "## Fix the reported issue", usage };
        },
        async judgeReviewCheck({ onEvent }) {
            eventUsage(onEvent, "gatekeeper");
            return { result: "pass", detail: "Reviewed the diff" };
        },
        async runShipper({ onEvent }) {
            eventUsage(onEvent, "shipper");
            return { title: "[Nightshift] Fixture fallback", body: "## What changed\n\nNew feature", fallback: true, usage };
        },
    };
}

function boardFixture(h) {
    return {
        async claim(holder) {
            const job = h.queued;
            h.queued = null;
            if (!job) return null;
            return { task: structuredClone(h.card), lease: { epoch_id: "test-lease", holder, job } };
        },
        async heartbeat() { return { hold_requested: h.hold }; },
        // No lost contact and no status route are needed by these job tests.
        lostContact: () => null,
        async status() {},
        async saveAcceptanceChecks(id, epoch, checks, key) {
            assert.equal(id, h.card.id);
            assert.equal(epoch, "test-lease");
            h.acceptances.set(key, checks);
            h.card.acceptance_checks = checks;
        },
        async event(_id, _epoch, body) { h.events.set(body.idempotency_key, body); },
        async session(id, epoch, body) {
            assert.equal(id, h.card.id);
            assert.equal(epoch, "test-lease");
            h.sessions.push(body);
        },
        async result(_id, _epoch, body) {
            h.results.push(body);
            if (body.branch) h.card.branch = body.branch;
        },
    };
}

export async function setupJobs(t, override = {}) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-jobs-"));
    const previous = Object.fromEntries(secretNames.map((name) => [name, process.env[name]]));
    Object.assign(process.env, credentials);
    const h = { dir, remote: bareRemote(dir), agents: fakeAgents(), card: { id: 42, attempt: 1, title: "Fixture", acceptance_checks: [check], retry_limit: 3 },
        acceptances: new Map(), events: new Map(), results: [], sessions: [], hold: false };
    const state = createState(dir);
    const logFile = join(dir, "state", "run-log.jsonl");
    const log = createRunLog({ file: logFile, secrets });
    h.entries = () => readFileSync(logFile, "utf8").trimEnd().split("\n").map((line) => {
        for (const secret of secrets) assert.ok(!line.includes(secret), "credential in run log");
        const entry = JSON.parse(line);
        assert.ok(entry.event);
        return entry;
    });
    t.after(() => {
        try {
            assert.ok(h.entries().length > 0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
            for (const name of secretNames) {
                if (previous[name] === undefined) delete process.env[name];
                else process.env[name] = previous[name];
            }
        }
    });
    const bin = join(dir, "fake-tirion");
    copyFileSync(new URL("./fake-tirion.sh", import.meta.url), bin);
    chmodSync(bin, 0o700);
    const config = readHarnessConfig({ ...credentials, BOARD_URL: "http://127.0.0.1:1", HARNESS_DATA_DIR: dir,
        HARNESS_REPO_URL: h.remote, HARNESS_MAX_TOOL_CALLS: "1", HARNESS_HEARTBEAT_MS: "15", TIRION_BIN: bin,
        HARNESS_APP_INSTALL_CMD: "node fixture.cjs install", HARNESS_APP_BUILD_CMD: "node fixture.cjs build", HARNESS_APP_START_CMD: "node fixture.cjs start", ...override });
    Object.assign(h, { config: { ...config, repo: "fixture/example" }, state, log, board: boardFixture(h), workspace: state.workspaceFor(h.card.id), artifacts: createArtifacts(dir, state) });
    attachDispatcher(h);
    return h;
}

function attachDispatcher(h) {
    // No test reaches the OpenCode usage address: a test that needs a usage answer sets h.usage.
    h.dispatcher = createDispatcher({ ...h, usage: h.usage ?? (async () => null), jobs: Object.fromEntries(Object.entries(JOBS).map(([name, job]) => [name, {
        ...job, create: ({ journal }) => job.create({ journal: h.wrapJournal?.(journal) ?? journal,
            agents: h.agents, config: h.config, githubApiUrl: h.apiUrl }),
    }])) });
    h.dispatch = (job) => {
        h.queued = job;
        return h.dispatcher.runOnce();
    };
    h.get = (job, name, attempt = h.card.attempt) => h.artifacts.read(h.card.id, h.artifacts.latestThread(h.card.id, job, attempt), name);
}

export function markTestsFail(h, permanent = false) {
    const dir = join(h.workspace, ".nightshift");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "test-must-fail"), "");
    if (permanent) writeFileSync(join(dir, "test-permanent-failure"), "");
}

const pulls = "/repos/fixture/example/pulls";
const actions = "/repos/fixture/example/actions";

function remoteSha(h) {
    const ref = "refs/heads/agent/task-42";
    return existsSync(join(h.remote, ref)) ? git(h.dir, "--git-dir", h.remote, "rev-parse", ref) : undefined;
}

// Card PRs are number 7; the morning integration -> main PR is number 8.
function storedPulls(api) {
    return [api.pull, api.morning].filter(Boolean);
}

function pullList(api, query) {
    const state = query.get("state") ?? "open";
    const head = query.get("head")?.split(":")[1];
    const base = query.get("base");
    return storedPulls(api).filter((pull) => (state === "closed") === Boolean(pull.merged) &&
        (!head || pull.head.ref === head) && (!base || pull.base.ref === base));
}

function findPull(api, number) {
    const pull = storedPulls(api).find((candidate) => candidate.number === Number(number));
    if (!pull) throw Object.assign(new Error("Not Found"), { status: 404 });
    return pull;
}

function mergePull(api, pull, body) {
    if (api.mergeStatus) throw Object.assign(new Error("Pull Request is not mergeable"), { status: api.mergeStatus });
    if (pull.merged) throw Object.assign(new Error("Pull Request is already merged"), { status: 405 });
    api.merges.push(body);
    Object.assign(pull, { merged: true, state: "closed", merged_at: new Date().toISOString(), merge_commit_sha: api.mergeSha ?? "a".repeat(40) });
    return { sha: pull.merge_commit_sha, merged: true };
}

function workflowReply(h, api, url) {
    const { pathname, searchParams } = url;
    if (api.runsStatus && pathname === `${actions}/runs`) throw Object.assign(new Error("Server error"), { status: api.runsStatus });
    if (pathname === `${actions}/runs`) {
        const runs = api.runs.map((run) => ({ event: "pull_request", head_sha: remoteSha(h), ...run }));
        return { workflow_runs: runs.filter((run) => run.head_sha === searchParams.get("head_sha") && run.event === searchParams.get("event")) };
    }
    if (/^\/repos\/fixture\/example\/actions\/runs\/\d+\/jobs$/u.test(pathname)) return { jobs: api.jobs };
    throw new Error("Unexpected GitHub route");
}

function pullCollection(api, method, searchParams, body) {
    if (method === "GET") return pullList(api, searchParams);
    api.opens++;
    const number = body.base === "main" ? 8 : 7;
    const pull = { ...body, number, html_url: `${api.url}/fixture/example/pull/${number}`, node_id: `node-${number}`,
        head: { ref: body.head }, base: { ref: body.base }, state: "open", changed_files: 2, merged: false };
    if (number === 8) api.morning = pull;
    else api.pull = pull;
    return pull;
}

function githubReply(h, api, url, method, body) {
    const { pathname, searchParams } = url;
    if (pathname.startsWith(`${actions}/`)) return workflowReply(h, api, url);
    if (pathname === pulls) return pullCollection(api, method, searchParams, body);
    const match = /^\/repos\/fixture\/example\/pulls\/(\d+)(\/merge)?$/u.exec(pathname);
    if (match) {
        const pull = findPull(api, match[1]);
        if (match[2] && method === "PUT") return mergePull(api, pull, body);
        if (method === "PATCH") {
            api.updates.push({ number: pull.number, ...body });
            Object.assign(pull, body);
            return pull;
        }
        return { ...pull, mergeable: api.mergeable, head: { ...pull.head, sha: remoteSha(h) } };
    }
    if (pathname === "/graphql") {
        api.marks++;
        api.pull.draft = false;
        return { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } };
    }
    throw new Error("Unexpected GitHub route");
}

function sonarReply(h, api, path) {
    const kind = path.split("/").at(-1);
    if (kind === "list") {
        api.polls++;
        const ref = "refs/heads/agent/task-42";
        if (!existsSync(join(h.remote, ref))) return { pullRequests: [] };
        const sha = git(h.dir, "--git-dir", h.remote, "rev-parse", ref);
        return { pullRequests: api.missing ? [] : [{ key: "7", commit: { sha }, status: { qualityGateStatus: api.gate } }] };
    }
    // Each gate read takes the next status from gateReads, and the default status once they run out.
    if (kind === "project_status") return { projectStatus: { status: api.gateReads.shift() ?? api.gate } };
    const responses = {
        component: {}, "component_tree": { components: [] },
        search: path.includes("issues") ? { issues: api.issues } : { hotspots: api.hotspots },
    };
    return responses[kind] ?? {};
}

async function apiRequest(h, api, req, res) {
    const url = new URL(req.url, api.url);
    const sonar = url.pathname.startsWith("/api/");
    const token = sonar ? credentials.SONAR_TOKEN : credentials.GITHUB_TOKEN;
    if (req.headers.authorization !== `Bearer ${token}` || secrets.some((value) => req.url.includes(value))) {
        res.writeHead(401).end();
        return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    api.requests.push({ method: req.method, path: url.pathname, search: url.search, body });
    const logMatch = /\/jobs\/(\d+)\/logs$/u.exec(url.pathname);
    if (logMatch) {
        res.writeHead(302, { Location: `${api.blobUrl}/logs/${logMatch[1]}` }).end();
        return;
    }
    if (api.hangRuns && url.pathname === `${actions}/runs`) return;
    const value = sonar ? sonarReply(h, api, url.pathname) : githubReply(h, api, url, req.method, body);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
}

export async function attachApis(t, h, options = {}) {
    const api = { missing: false, gate: "OK", issues: [], hotspots: [], opens: 0, updates: [], marks: 0, polls: 0, requests: [], merges: [],
        runs: [], jobs: [], logText: "", blobRequests: [], gateReads: [], ...options };
    const server = createServer((req, res) => void apiRequest(h, api, req, res).catch((error) => {
        res.writeHead(error.status ?? 400, { "Content-Type": "application/json" }).end(JSON.stringify({ message: error.message }));
    }));
    // A second origin stands in for GitHub's log download host; it records whether the token reached it.
    const blob = createServer((req, res) => {
        api.blobRequests.push({ path: req.url, authorization: req.headers.authorization });
        res.writeHead(200, { "Content-Type": "text/plain" }).end(api.logText);
    });
    server.listen(0, "127.0.0.1");
    blob.listen(0, "127.0.0.1");
    await Promise.all([once(server, "listening"), once(blob, "listening")]);
    t.after(() => { server.closeAllConnections(); server.close(); blob.closeAllConnections(); blob.close(); });
    api.url = h.apiUrl = `http://127.0.0.1:${server.address().port}`;
    api.blobUrl = `http://127.0.0.1:${blob.address().port}`;
    h.config.sonar = { ...h.config.sonar, projectKey: "fixture-project", baseUrl: api.url };
    return api;
}

export async function until(predicate, timeout = 5_000) {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
        assert.ok(Date.now() < deadline, "Timed out waiting for H2 job state");
        await delay(5);
    }
}
