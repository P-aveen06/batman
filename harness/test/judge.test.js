import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RUN_STARTED_AT } from "../../board/src/ui/run-config.js";
import { addBar, countFrom } from "../judge/board.js";
import { answer, loadPages } from "../judge/demo-app/server.js";
import { branchSha, createDemoRepo, demoRepoIds, git, squashMerge } from "../judge/demo-repo.js";
import { createDemoProjects } from "../judge/harness.js";
import { logLine, readRunLog, recentLines, restartStory, restartText } from "../judge/log-view.js";
import { createSimulatedModel, pageOf } from "../judge/model.js";
import { pullHtml } from "../judge/pull-page.js";
import { createServices } from "../judge/services.js";
import { bareRepo, publicUrl } from "../judge/settings.js";
import { harnessEnv, startJudgeRun } from "../judge/start.js";
import { withStops } from "../judge/stops.js";
import { DEMO_MODULES, DEMO_PROJECT, projectFromName } from "../judge/tickets.js";
import { STEPS as BUILD } from "../jobs/build.js";
import { STEPS as SHIP } from "../jobs/ship.js";
import { STEPS as VALIDATION } from "../jobs/validation.js";
import { UnknownProjectError } from "../lib/projects.js";
import { createFakeBoard } from "./fixtures/judge-board.js";

const ticket = {
    id: "a1b2c3d4", project_id: DEMO_PROJECT.id, title: "Add a <menu> page", description: "Coffee,\nchai and toast.",
};
const fast = {
    JUDGE_PACE: "0.03", HARNESS_CLAIM_MS: "20", HARNESS_HEARTBEAT_MS: "50", SONAR_POLL_INTERVAL_MS: "20", HARNESS_RETRY_DELAYS_MS: "1,2",
};

const createDir = () => mkdtempSync(join(tmpdir(), "batman-judge-"));
const removeDir = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

function temporaryDir(t) {
    const dir = createDir();
    t.after(() => removeDir(dir));
    return dir;
}

async function until(predicate, what, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    while (!await predicate()) {
        assert.ok(Date.now() < deadline, `Timed out waiting for ${what}`);
        await delay(20);
    }
}

async function freePort() {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    server.close();
    await once(server, "close");
    return port;
}

function writePage(site) {
    mkdirSync(site, { recursive: true });
    writeFileSync(join(site, "index.html"), "<title>Board</title>");
    return { site };
}

async function startRun(t, fake) {
    const lines = [];
    const dir = createDir();
    const run = await startJudgeRun({
        dir, port: await freePort(), address: "http://judge.test", print: (line) => lines.push(line),
        prepare: async () => writePage(join(dir, "site")),
        board: () => fake.listen(), analysisMs: 0, settings: fast,
    });
    // The harness writes into the folder until it has stopped, so the folder goes last.
    t.after(async () => {
        await run.stop();
        removeDir(dir);
    });
    const call = async (path, body, headers = { "X-Batman-Judge": "1" }) => {
        const response = await fetch(run.localUrl + path, body && { method: "POST", headers, body: JSON.stringify(body) });
        const text = await response.text();
        return { status: response.status, text, json: () => JSON.parse(text) };
    };
    return { ...run, dir, lines, call, status: async () => (await call("/judge/status")).json() };
}

test("a judge pulls the plug while a ticket is written, plugs it back in, and only the cut step runs again", { timeout: 90_000 }, async (t) => {
    const fake = createFakeBoard(ticket);
    const run = await startRun(t, fake);
    const { dir } = run;
    assert.deepEqual(fake.seen.projects.map(({ id }) => id), [DEMO_PROJECT.id]);
    assert.deepEqual(fake.seen.modules.map(({ key, autopilot }) => [key, autopilot]), DEMO_MODULES.map(({ key }) => [key, false]));

    fake.start();
    await until(async () => (await run.status()).log.at(-1)?.includes("step_started    build / 03-run-tirion"), "the stand-in for Tirion");
    const before = (await run.status()).plug;
    const pulled = (await run.call("/judge/plug", { in: false })).json();
    assert.deepEqual([pulled.plug.state, pulled.plug.signal, pulled.plug.pid], ["stopped", "SIGKILL", before.pid]);
    assert.throws(() => process.kill(before.pid, 0), { code: "ESRCH" });
    assert.equal(fake.seen.stops, 1);

    const plugged = (await run.call("/judge/plug", { in: true })).json();
    assert.equal(plugged.plug.state, "running");
    assert.notEqual(plugged.plug.pid, before.pid);
    await until(async () => (await run.status()).story, "the restart");
    assert.equal((await run.status()).story, "Batman picked up where it stopped.\nKept from before the kill: the branch and the plan. " +
        "It went on with writing the code. Only that step started over, because the kill cut it off.");

    await until(() => fake.seen.results.length === 3, "the merge");
    assert.deepEqual(fake.seen.results.map(({ job, outcome }) => [job, outcome]), [["build", "done"], ["validation", "done"], ["ship", "done"]]);
    assert.equal(fake.seen.epochs, 3);
    const { file, page } = pageOf(ticket);
    const merged = await git(bareRepo(dir, DEMO_PROJECT.id), "show", `agent/integration:${file}`);
    assert.ok(merged.startsWith("// SIMULATED") && merged.includes(JSON.stringify(page.text)));

    const entries = await readRunLog(join(dir, "harness", "state", "run-log.jsonl"));
    assert.ok(entries.length > 0 && entries.every(({ sha }) => sha === "SIMULATED"));
    assert.deepEqual(entries.filter(({ level }) => level === "error"), []);
    assert.ok(fake.seen.sessions.every(({ model }) => model === "simulated"));
    const { pr_url: address } = fake.seen.results.at(-1);
    assert.equal(address, `http://judge.test/simulated_run/${DEMO_PROJECT.id}/pull/1`);
    const pull = await run.call(new URL(address).pathname);
    assert.ok(pull.text.includes("SIMULATED pull request") && pull.text.includes("<strong>Merged</strong>"));
    assert.ok(run.lines.some((line) => line.includes("was killed with SIGKILL")));
});

test("one address serves the page, the board's data and the plug, and only its own page can press the buttons", async (t) => {
    const fake = createFakeBoard(ticket);
    const run = await startRun(t, fake);
    const { dir } = run;
    assert.ok((await run.call("/")).text.includes("<title>Board</title>"));
    assert.deepEqual((await run.call("/api/some/data?x=1")).json(), { path: "/api/some/data?x=1" });
    assert.equal((await run.call("/api/missing")).status, 404);
    const [foreign] = await once(get(run.localUrl, { headers: { Host: "elsewhere.example" } }), "response");
    assert.equal(foreign.resume().statusCode, 403);

    await run.call("/judge/plug", { in: false }, {});
    assert.equal((await run.status()).plug.state, "running");

    const added = await run.call("/judge/projects", { name: "  My  Shop! " });
    assert.deepEqual([added.status, added.json()], [201, { id: "my-shop" }]);
    assert.equal(fake.seen.projects.at(-1).name, "My Shop! (simulated)");
    assert.deepEqual((await demoRepoIds(dir)).sort((a, b) => a.localeCompare(b)), ["corner-cafe", "my-shop"]);
    assert.equal((await run.call("/judge/projects", { name: "!!" })).status, 400);
    assert.equal((await run.call(`/simulated_run/${DEMO_PROJECT.id}/pull/9`)).status, 404);
});

test("the harness gets made-up keys, never the judge's own", () => {
    const own = { PATH: "/bin", GITHUB_TOKEN: "own-github", OPENCODE_API_KEY: "own-model", SONAR_TOKEN: "own-sonar" };
    const env = harnessEnv({ dir: "/data", boardUrl: "http://127.0.0.1:1", serverUrl: "http://127.0.0.1:2", token: "local", tirion: "/tirion" }, own);
    assert.equal(env.PATH, "/bin");
    assert.ok(!Object.values(env).some((value) => value.startsWith("own-")));
    assert.equal(env.OPENCODE_API_KEY, undefined);
});

test("the address is the forwarded one in GitHub Codespaces and localhost elsewhere", () => {
    assert.equal(publicUrl(8787, {}), "http://localhost:8787");
    assert.equal(publicUrl(8787, { CODESPACE_NAME: "bat-1", GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: "app.github.dev" }), "https://bat-1-8787.app.github.dev");
});

const at = (time, event, more = {}) => ({ ts: `2026-12-23T${time}.000Z`, event, ...more });

test("the judge run's board shows a reported stop until the harness is back", async () => {
    let pause = null;
    const DB = { prepare: (sql) => ({
        bind: (_id, code, startedAt) => ({ run: async () => { pause = { code, started_at: startedAt }; } }),
        first: async () => { assert.match(sql, /ended_at IS NULL/u); return pause; },
    }) };
    const harness = { state: "working", code: null, since: null };
    const board = withStops({ fetch: async (request) => (request.method === "GET" ? Response.json({ harness, next: "x" }) : new Response(null, { status: 401 })) });
    const call = (path, options) => board.fetch(new Request(`http://localhost${path}`, options), { DB, HARNESS_TOKEN: "local" });
    const stop = (token) => call("/api/harness/stopped", { method: "POST", headers: { Authorization: `Bearer ${token}` } });

    assert.equal((await stop("wrong")).status, 401);
    assert.deepEqual((await (await call("/api/status")).json()).harness, harness);
    assert.equal((await stop("local")).status, 204);
    const stopped = await (await call("/api/status")).json();
    assert.deepEqual(stopped, { harness: { state: "offline", code: "offline", since: pause.started_at }, next: "x" });
    assert.deepEqual((await (await call("/api/projects")).json()).harness, harness);
    pause = null;
    assert.deepEqual((await (await call("/api/status")).json()).harness, harness);
});

test("the restart story appears only after a kill, and says whether a step was cut off", () => {
    const start = at("10:00:00", "harness_start");
    const replay = at("10:01:01", "step_replayed", { job: "build", step: "02-plan" });
    const next = (stepAttempt) => at("10:01:02", "step_started", { job: "build", step: "03-run-tirion", details: { stepAttempt } });
    assert.equal(restartStory([]), null);
    assert.equal(restartStory([start, next(1)]), null);
    assert.equal(restartStory([start, at("10:00:30", "shutdown"), start, next(1)]), null);
    assert.equal(restartStory([start, next(1), start, replay]), null);
    assert.equal(restartStory([start, next(1), start, replay, next(2)]).ranAgain, true);
    assert.deepEqual(restartStory([start, at("10:00:40", "step_succeeded"), start, replay, next(1)]),
        { job: "build", replayed: ["02-plan"], step: "03-run-tirion", ranAgain: false });
    assert.equal(logLine(next(2)), "10:01:02  step_started    build / 03-run-tirion  (stepAttempt 2)");
    assert.deepEqual(recentLines([start, at("10:00:10", "model_call"), at("10:00:20", "card_moved", { job: "ship", details: { outcome: "done" } })], 5),
        ["10:00:00  harness_start ", "10:00:20  card_moved      ship  done"]);
});

test("the restart story reads as plain text for every step that a kill can hit", () => {
    for (const [job, steps] of Object.entries({ build: BUILD, validation: VALIDATION, ship: SHIP })) {
        steps.forEach((step, index) => {
            const text = restartText({ job, replayed: steps.slice(0, index), step, ranAgain: true });
            assert.match(text, /^Batman picked up where it stopped\.\n.+ It went on with [a-z' ]+\. Only that step started over, because the kill cut it off\.$/u);
            assert.doesNotMatch(text, /undefined|null|\d/u);
        });
    }
    assert.match(restartText({ job: "build", replayed: [], step: BUILD[0], ranAgain: true }), /\nThe kill came before the first step was finished\. It went on with preparing the branch\./u);
    assert.match(restartText({ job: "ship", replayed: [], step: SHIP[0], ranAgain: false }), /the finished build and the passed checks\. It went on with writing the pull request text\.$/u);
    assert.match(restartText({ job: "build", replayed: [], step: BUILD[0], ranAgain: false }), /^Batman is running again\.\nThe kill cut nothing off\. It went on with preparing the branch\.$/u);
    assert.equal(restartText(null), null);
});

test("a log line that a kill cut in half is left out", async (t) => {
    const file = join(temporaryDir(t), "run-log.jsonl");
    assert.deepEqual(await readRunLog(file), []);
    writeFileSync(file, '{"event":"claim"}\n{"event":"step_st');
    assert.deepEqual(await readRunLog(file), [{ event: "claim" }]);
});

test("the built page gets the bar and counts from the start of the judge run", async (t) => {
    const site = temporaryDir(t);
    mkdirSync(join(site, "assets"));
    writeFileSync(join(site, "index.html"), "<head><title>Batman</title></head>");
    writeFileSync(join(site, "assets", "index.js"), `const start = "${RUN_STARTED_AT}";`);
    await countFrom(site, "2026-12-24T01:02:03.000Z");
    await addBar(site);
    assert.equal(readFileSync(join(site, "assets", "index.js"), "utf8"), 'const start = "2026-12-24T01:02:03.000Z";');
    assert.match(readFileSync(join(site, "index.html"), "utf8"), /\/judge\/bar\.css.*\n.*\/judge\/bar\.js.*\n<\/head>/u);
    assert.match(readFileSync(join(site, "judge", "bar.js"), "utf8"), /Pull the plug/u);
});

test("a pull request page shows text from a ticket as text", () => {
    const html = pullHtml({ number: 1, title: "<img src=x>", body: "a & b", draft: true, diff: "+<b>", head: { ref: "agent/x" }, base: { ref: "main" } });
    assert.ok(html.includes("&lt;img src=x&gt;") && html.includes("a &amp; b") && html.includes("+&lt;b&gt;"));
    assert.ok(html.includes("<strong>Draft</strong>") && !html.includes("<img"));
});

test("a merge is refused when the base branch has moved on, and pull requests survive a restart", async (t) => {
    const dir = temporaryDir(t);
    await createDemoRepo(dir, "shop");
    await createDemoRepo(dir, "shop");
    const repo = bareRepo(dir, "shop");
    const main = await branchSha(repo, "main");
    const commit = (title) => git(repo, "commit-tree", `${main}^{tree}`, "-p", main, "-m", title);
    await git(repo, "update-ref", "refs/heads/agent/integration", main);
    await git(repo, "update-ref", "refs/heads/agent/task-1", await commit("Change"));
    const options = { dir, address: "http://judge.test" };
    const base = "/repos/simulated_run/shop/pulls";
    const services = createServices(options);
    const opened = await services.github("POST", base, new URLSearchParams(), { head: "agent/task-1", base: "agent/integration", title: "Change", body: "", draft: true });
    assert.deepEqual([opened.body.number, opened.body.state], [1, "open"]);
    assert.deepEqual((await services.sonar("/api/project_pull_requests/list", new URLSearchParams({ project: "shop" }))).body.pullRequests, []);

    await git(repo, "update-ref", "refs/heads/agent/integration", await commit("Someone else's change"));
    const again = createServices(options);
    assert.equal((await again.github("PUT", `${base}/1/merge`, new URLSearchParams(), { commit_title: "Change" })).status, 409);
    assert.equal(await squashMerge(repo, { base: "missing", head: "agent/task-1", title: "x" }), null);
    await assert.rejects(git(repo, "show", "missing"), /git show failed/u);
});

test("the simulated GitHub and SonarQube know only the demo projects", async (t) => {
    const services = createServices({ dir: temporaryDir(t), address: "http://judge.test" });
    const query = new URLSearchParams();
    await assert.rejects(services.github("GET", "/repos/someone/else/pulls", query), { status: 404 });
    await assert.rejects(services.sonar("/api/unknown", query), { status: 404 });
});

test("the stand-in for Tirion works only in a folder that the harness made for a ticket", (t) => {
    const dir = temporaryDir(t);
    const elsewhere = join(dir, "elsewhere");
    for (const folder of [elsewhere, join(dir, "workspaces", "card-1")]) mkdirSync(folder, { recursive: true });
    const run = (workspace, result) => execFileSync(process.execPath, [
        fileURLToPath(new URL("../judge/tirion.js", import.meta.url)), "-C", workspace, "--result-file", result,
    ], { env: { ...process.env, HARNESS_DATA_DIR: dir }, stdio: "pipe", input: "" });
    assert.throws(() => run(elsewhere, "build-1-03-run-tirion.json"), /did not make this folder or file/u);
    assert.throws(() => run(join(dir, "workspaces", "card-1"), join(elsewhere, "result.json")), /did not make this folder or file/u);
    assert.deepEqual([elsewhere, join(dir, "workspaces", "card-1")].flatMap((folder) => readdirSync(folder)), []);
});

test("only demo projects get a config, each with its own repo", async (t) => {
    const dir = temporaryDir(t);
    const projects = await createDemoProjects({ sonar: {} }, dir);
    assert.deepEqual(projects.ids, []);
    assert.throws(() => projects.configFor("shop"), UnknownProjectError);
    await createDemoRepo(dir, "shop");
    await projects.refresh();
    const { repo, repoUrl, sonar } = projects.configFor("shop");
    assert.deepEqual([projects.ids, repo, repoUrl, sonar.projectKey], [["shop"], "simulated_run/shop", bareRepo(dir, "shop"), "shop"]);
});

test("the simulated model names its limits, and a ticket without letters still gets a page", async () => {
    const model = createSimulatedModel();
    await assert.rejects(model.generate({ messages: [{ role: "user", content: [{ text: "Hello" }] }] }), /no answer for this agent/u);
    assert.deepEqual(pageOf({ id: "ABCDEFGH", title: "中文" }).page, { title: "中文", text: "No description." });
    assert.equal(pageOf({ id: "ABCDEFGH", title: "中文" }).file, "pages/page-abcdef.js");
    assert.throws(() => projectFromName(undefined), RangeError);
});

test("the demo app serves its pages", async () => {
    const pages = await loadPages();
    assert.deepEqual(answer(pages, "/").body.pages, [{ slug: "welcome", title: "Welcome" }]);
    assert.equal(answer(pages, "/pages/welcome").body.title, "Welcome");
    assert.equal(answer(pages, "/pages/none").status, 404);
});
