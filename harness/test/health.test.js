import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readHarnessConfig } from "../lib/config.js";
import { createHealthCheck, healthState, monitorHealth } from "../lib/health.js";
import { readProjects } from "../lib/projects.js";
import { setupHealthApis } from "./fixtures/health-support.js";

async function setup(t) {
    const api = await setupHealthApis(t);
    const config = readHarnessConfig({ ...api.env, BOARD_URL: api.url, HARNESS_TOKEN: "test-harness-token" });
    const delays = [];
    const check = createHealthCheck(config, {
        fetch: api.fetch, model: { provider: "opencode", apiKey: api.env.OPENCODE_API_KEY },
        pause: async (ms) => { delays.push(ms); },
    });
    return { ...api, check: () => check(new AbortController().signal), delays };
}

for (const service of ["sonar", "github", "opencode"]) {
    test(`${service} validates the credential, rejects HTTP 401 without retry, and tolerates a transient 503`, async (t) => {
        const h = await setup(t);
        assert.deepEqual(await h.check(), []);
        assert.deepEqual(h.requests.sort(), ["github", "opencode", "sonar"]);
        h.replies[service].push(401);
        assert.deepEqual(await h.check(), [{ service, status: 401 }]);
        assert.equal(h.requests.filter((value) => value === service).length, 2);
        assert.deepEqual(h.delays, []);
        h.replies[service].push(503);
        assert.deepEqual(await h.check(), []);
        assert.equal(h.requests.filter((value) => value === service).length, 4);
        assert.deepEqual(h.delays, [1_000]);
    });
}

test("rejects a false Sonar validation, missing GitHub push permission, and OpenCode HTTP 403", async (t) => {
    const h = await setup(t);
    h.replies.sonar.push({ body: { valid: false } });
    h.replies.github.push({ body: { permissions: { push: false } } });
    h.replies.opencode.push(403);
    assert.deepEqual(await h.check(), [
        { service: "sonar", status: "invalid_credentials" }, { service: "github", status: "missing_push_permission" },
        { service: "opencode", status: 403 },
    ]);
    assert.deepEqual(h.delays, []);
});

test("recovers after a dropped connection but marks a service unhealthy after three failed attempts", async (t) => {
    const h = await setup(t);
    h.replies.sonar.push("drop");
    assert.deepEqual(await h.check(), []);
    h.replies.github.push(503, 502, 503);
    assert.deepEqual(await h.check(), [{ service: "github", status: 503 }]);
    h.replies.opencode.push("drop", "drop", "drop");
    assert.deepEqual(await h.check(), [{ service: "opencode", status: "network_error" }]);
    assert.deepEqual(h.delays, [1_000, 1_000, 5_000, 1_000, 5_000]);
});

const projectConfig = readHarnessConfig({
    BOARD_URL: "http://127.0.0.1:1", HARNESS_TOKEN: "test-harness-token", GITHUB_TOKEN: "test-github-token",
    SONAR_TOKEN: "test-sonar-token", HARNESS_REPO_URL: "https://github.com/owner/alpha",
});
const alpha = { id: "alpha", repoUrl: "https://github.com/owner/alpha", sonarProjectKey: "owner_alpha" };
const beta = { id: "beta", repoUrl: "https://github.com/owner/beta", sonarProjectKey: "owner_beta" };
const signal = () => new AbortController().signal;

// Answers each check without a network call. GitHub answers with the status given for its path, 200 by default.
function stubFetch(githubStatus = {}) {
    const requests = [];
    const fetch = async (url) => {
        requests.push(url);
        const { hostname, pathname } = new URL(url);
        if (hostname !== "api.github.com") return Response.json(hostname === "opencode.ai" ? {} : { valid: true });
        const status = githubStatus[pathname] ?? 200;
        return status === 200 ? Response.json({ permissions: { push: true } }) : new Response(null, { status });
    };
    return { fetch, requests };
}

function listedProjects(t, list) {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-health-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "projects.json");
    writeFileSync(file, JSON.stringify({ projects: list }));
    return readProjects(projectConfig, { HARNESS_PROJECTS_FILE: file });
}

test("checks GitHub push for each listed project, Sonar and OpenCode once, and names the project that fails", async (t) => {
    const { fetch, requests } = stubFetch({ "/repos/owner/beta": 403 });
    const projects = listedProjects(t, [alpha, beta]);
    const check = createHealthCheck(projectConfig, { fetch, pause: async () => {}, model: { provider: "opencode", apiKey: "test-opencode-key" }, projects });
    assert.deepEqual(await check(signal()), [{ service: "github", status: 403, project: "beta" }]);
    assert.deepEqual(requests.map((url) => new URL(url).pathname).sort(), ["/api/authentication/validate", "/console/api/v1/models", "/repos/owner/alpha", "/repos/owner/beta"]);
});

test("with an OpenAI key, the OpenAI model list is checked and OpenCode is never asked", async () => {
    const statuses = [200, 401];
    const requests = [];
    const fetch = async (url, { headers }) => {
        const { hostname } = new URL(url);
        if (hostname === "api.github.com") return Response.json({ permissions: { push: true } });
        if (hostname === "sonarqube.us") return Response.json({ valid: true });
        requests.push({ url, key: headers.Authorization });
        return Response.json({ object: "list", data: [] }, { status: statuses.shift() });
    };
    const check = createHealthCheck(projectConfig, { fetch, pause: async () => {}, model: { provider: "openai", apiKey: "test-openai-key" } });
    assert.deepEqual(await check(signal()), []);
    assert.deepEqual(await check(signal()), [{ service: "openai", status: 401 }]);
    assert.deepEqual(requests, Array(2).fill({ url: "https://api.openai.com/v1/models", key: "Bearer test-openai-key" }));

    const withoutKey = createHealthCheck(projectConfig, { fetch, pause: async () => {}, model: { provider: "openai", apiKey: "" } });
    assert.deepEqual(await withoutKey(signal()), [{ service: "openai", status: "missing_credential" }]);
});

test("without a projects file, the one HARNESS_REPO_URL check names no project", async () => {
    const { fetch, requests } = stubFetch({ "/repos/owner/alpha": 403 });
    const check = createHealthCheck(projectConfig, { fetch, pause: async () => {}, model: { provider: "opencode", apiKey: "test-opencode-key" } });
    assert.deepEqual(await check(signal()), [{ service: "github", status: 403 }]);
    assert.equal(requests.filter((url) => url.startsWith("https://api.github.com")).length, 1);
});

test("a project without a GitHub token is reported as missing its credential, with the project", async (t) => {
    const withoutToken = readHarnessConfig({
        BOARD_URL: "http://127.0.0.1:1", HARNESS_TOKEN: "test-harness-token", SONAR_TOKEN: "test-sonar-token",
        HARNESS_REPO_URL: "https://github.com/owner/alpha",
    });
    const { fetch } = stubFetch();
    const projects = listedProjects(t, [alpha]);
    const check = createHealthCheck(withoutToken, { fetch, pause: async () => {}, model: { provider: "opencode", apiKey: "test-opencode-key" }, projects });
    assert.deepEqual(await check(signal()), [{ service: "github", status: "missing_credential", project: "alpha" }]);
});

test("the claim state lets the healthy projects claim, unless a failure has no project", () => {
    assert.deepEqual(healthState([]), { all: true, failed: [] });
    assert.deepEqual(healthState([{ service: "github", status: 403, project: "beta" }, { service: "github", status: 404, project: "gamma" }]),
        { all: true, failed: ["beta", "gamma"] });
    assert.deepEqual(healthState([{ service: "github", status: 403, project: "beta" }, { service: "github", status: 404, project: "beta" }]),
        { all: true, failed: ["beta"] });
    assert.deepEqual(healthState([{ service: "github", status: 403, project: "beta" }, { service: "sonar", status: 401 }]),
        { all: false, failed: ["beta"] });
});

test("a low disk is reported to the board but does not stop any claim", () => {
    assert.deepEqual(healthState([{ service: "disk", status: "low_space" }]), { all: true, failed: [] });
    assert.deepEqual(healthState([{ service: "disk", status: "low_space" }, { service: "github", status: 403, project: "beta" }]),
        { all: true, failed: ["beta"] });
});

test("monitorHealth reports each change, logs one line per failure, and hands the dispatcher its claim state", async () => {
    const controller = new AbortController();
    const logs = [];
    const log = Object.fromEntries(["info", "warn", "error"].map((level) => [level, (event, fields) => logs.push({ level, event, ...fields })]));
    const beta = { service: "github", status: 403, project: "beta" };
    const gamma = { service: "github", status: 404, project: "gamma" };
    const rounds = [[beta, gamma], [], [{ service: "sonar", status: 401 }]];
    const states = [];
    const reports = [];
    await monitorHealth({
        check: async () => {
            if (rounds.length === 0) controller.abort();
            return rounds.shift() ?? [];
        },
        report: async (body) => { reports.push(body); },
        log, intervalMs: 0, wait: async () => {}, signal: controller.signal,
        setHealthy: (state) => { states.push(state); },
    });
    assert.deepEqual(states, [{ all: true, failed: ["beta", "gamma"] }, { all: true, failed: [] }, { all: false, failed: [] }]);
    assert.deepEqual(reports, [
        { healthy: false, failures: [beta, gamma] }, { healthy: true, failures: [] }, { healthy: false, failures: [{ service: "sonar", status: 401 }] },
    ]);
    assert.deepEqual(logs.filter(({ event }) => event === "health_check_failed").map(({ details }) => details), [beta, gamma, { service: "sonar", status: 401 }]);
    assert.equal(logs.filter(({ event }) => event === "health_check_recovered").length, 1);
});
