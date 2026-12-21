import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runMakePrs } from "../../evals/gatekeeper/make-prs.js";

const repo = "repos/P-aveen06/nightshift-todo-app";
const project = "P-aveen06_nightshift-todo-app";
const origin = "https://github.com/P-aveen06/nightshift-todo-app";
const base = "adc997680bac0bed7f406170c4e56fd3bbbcad48";
const start = Date.parse("2027-01-02T03:04:59-05:00");
const sha = "a".repeat(40);
const stale = "b".repeat(40);
const token = "test-token-not-a-secret";
const branch = "eval/gk-g1-202701020804";
const ref = `refs/heads/${branch}`;
const gate = (status = "OK") => ({ projectStatus: { status, conditions: [] } });
const pullList = (head = sha, status = "OK", key = 17) => ({ pullRequests: [
    { key: String(key), commit: { sha: head }, status: { qualityGateStatus: status } },
] });

function events(calls, verb) {
    return calls.filter((argv) => argv.includes(verb));
}

async function fakeRecorder(t, { existing = true, fetchUrl = `${origin}.git`, pushUrl = fetchUrl, routes = {},
    failCreate = false, failClose = false, failCommit = false } = {}) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "gatekeeper-prs-")));
    t.after(() => rm(dir, { force: true, recursive: true }));
    const clone = join(dir, ".cache", "nightshift-todo-app");
    const makeClone = () => mkdir(join(clone, ".git"), { recursive: true });
    if (existing) {
        await makeClone();
    }
    await Promise.all(["G1", "G2"].map((id) => mkdir(join(dir, "fixtures", id), { recursive: true })));
    const gitCalls = [];
    const ghCalls = [];
    const requests = [];
    const delays = [];
    const logs = [];
    let now = start;
    let number = 16;
    let head;

    async function git(argv, cwd) {
        gitCalls.push(argv);
        assert.ok(cwd.startsWith(join(dir, ".cache")));
        if (argv.includes("commit") && failCommit) {
            throw new Error(token);
        }
        if (argv[0] === "clone") {
            await makeClone();
        }
        if (argv[0] === "rev-parse") {
            return argv[1] === "HEAD" ? sha : clone;
        }
        if (argv[0] === "config" || argv[0] === "remote") {
            return argv.includes("--push") ? pushUrl : fetchUrl;
        }
        return "";
    }

    async function gh(argv) {
        ghCalls.push(argv);
        assert.deepEqual(argv.slice(0, 4), ["api", "--hostname", "github.com", "--method"]);
        const [, , , , method, endpoint] = argv;
        if (endpoint === repo) {
            return JSON.stringify({ default_branch: "trunk" });
        }
        if (method === "POST") {
            number++;
            head = argv.find((arg) => arg.startsWith("head=")).slice(5);
            if (failCreate) {
                throw new Error(token);
            }
            return JSON.stringify({ number, head: { sha } });
        }
        if (method === "GET") {
            return JSON.stringify([{ number, head: { sha, ref: head } }]);
        }
        if (failClose) {
            throw new Error(token);
        }
        return "";
    }

    const defaults = {
        "/api/project_pull_requests/list": () => pullList(sha, "OK", number),
        "/api/ce/component": () => ({}),
        "/api/qualitygates/project_status": () => gate(),
        "/api/issues/search": () => ({ issues: [] }),
        "/api/hotspots/search": () => ({ hotspots: [] }),
        "/api/measures/component_tree": () => ({ components: [] }),
    };
    async function sonar(url, opts) {
        const request = new URL(url);
        requests.push(request);
        assert.equal(request.origin, "https://sonarqube.us");
        assert.equal(opts.method, "GET");
        assert.equal(opts.headers.Authorization, `Bearer ${token}`);
        const respond = routes[request.pathname] ?? defaults[request.pathname];
        assert.ok(respond, `unexpected request: ${request.pathname}`);
        const response = respond(request.searchParams);
        return response instanceof Response ? response : Response.json(response);
    }

    const context = { dir, token: ` ${token} `, clock: () => now, git, gh, sonar, log: (line) => logs.push(line),
        sleep: async (ms) => { delays.push(ms); now += ms; } };
    const run = (...args) => runMakePrs({ ...context, args: args.length ? args : ["--cases", "G1"] });
    return { dir, run, gitCalls, ghCalls, requests, delays, logs };
}

function assertCleanup(fake, number = 17, branchRef = ref) {
    const endpoint = `${repo}/pulls/${number}`;
    assert.ok(events(fake.ghCalls, "PATCH").some((argv) => argv.includes(endpoint) && argv.includes("state=closed")));
    const deletion = events(fake.gitCalls, "--delete").find((argv) => argv.at(-1) === branchRef);
    assert.ok(deletion);
    assert.deepEqual(deletion.slice(-4), [`--force-with-lease=${branchRef}:${sha}`, "--delete", "origin", branchRef]);
}

test("dry-run plans the selected UTC branches without invoking runners or touching the cache", async (t) => {
    const fake = await fakeRecorder(t, { existing: false });
    assert.equal(await fake.run("--cases", "G9,G2,G9", "--dry-run"), true);
    assert.deepEqual(fake.logs, ["G9", "G2"].map((id) =>
        `${id}: eval/gk-${id.toLowerCase()}-202701020804; patch ${join(fake.dir, "fixtures", id, "patch.diff")}; remote origin (${origin})`));
    assert.deepEqual(await readdir(fake.dir), ["fixtures"]);
    assert.deepEqual([fake.gitCalls, fake.ghCalls, fake.requests, fake.delays], [[], [], [], []]);

    assert.equal(await fake.run("--dry-run"), true);
    assert.deepEqual(fake.logs.slice(2).map((line) => line.slice(0, 2)), "G1 G2 G3 G4 G5 G6 G7 G8 G9".split(" "));
    for (const args of [["--cases", "J1"], ["--cases", ""], ["--unknown"]]) {
        await assert.rejects(fake.run(...args), /Usage: make-prs\.js/u);
    }
});

test("the clone must have exactly the sample origin and push destination", async (t) => {
    for (const urls of [
        { fetchUrl: `${origin}-fork.git` },
        { fetchUrl: "https://github.com.example.invalid/P-aveen06/nightshift-todo-app" },
        { pushUrl: "git@github.com:someone-else/nightshift-todo-app.git" },
        { pushUrl: `${origin}\n${origin}` },
    ]) {
        const fake = await fakeRecorder(t, urls);
        assert.equal(await fake.run(), false);
        assert.match(fake.logs[0], /unexpected origin or push URL/u);
        assert.deepEqual([events(fake.gitCalls, "fetch"), events(fake.gitCalls, "push"), fake.ghCalls, fake.requests], [[], [], [], []]);
    }
});

test("opens a draft, waits for a reported gate on the matching PR and SHA, records, then cleans up", async (t) => {
    const replies = [pullList(sha, "OK", 18), pullList(stale), pullList(sha, "NONE"), {
        pullRequests: [{ key: "17", commit: { sha } }],
    }];
    const fake = await fakeRecorder(t, { routes: {
        "/api/project_pull_requests/list": () => replies.shift(),
    } });
    assert.equal(await fake.run(), true);
    assert.deepEqual(fake.delays, [20_000, 20_000, 20_000]);
    assert.equal(replies.length, 0);
    assert.deepEqual(events(fake.gitCalls, "fetch"), [["fetch", "--no-recurse-submodules", "origin"]]);
    const [worktree] = events(fake.gitCalls, "add");
    assert.deepEqual(worktree.slice(0, 5), ["worktree", "add", "-b", branch, "--"]);
    assert.equal(worktree.at(-1), base);
    assert.deepEqual(events(fake.gitCalls, "apply"), [["apply", "--index", "--", join(fake.dir, "fixtures", "G1", "patch.diff")]]);
    const [creation] = events(fake.gitCalls, "push");
    assert.deepEqual(creation.slice(-3), [`--force-with-lease=${ref}:`, "origin", `${ref}:${ref}`]);
    assert.deepEqual(events(fake.ghCalls, "POST")[0].slice(5), [`${repo}/pulls`,
        "-f", "title=[eval] Gatekeeper G1", "-f", "body=Temporary Gatekeeper eval PR; it will be closed after recording.",
        "-f", `head=${branch}`, "-f", "base=trunk", "-F", "draft=true"]);
    assert.ok(fake.requests.every(({ pathname, searchParams }) => pathname === "/api/project_pull_requests/list" ?
        searchParams.get("project") === project : searchParams.get("pullRequest") === "17"));
    const gates = fake.requests.filter(({ pathname }) => pathname === "/api/qualitygates/project_status");
    assert.deepEqual(gates.map(({ searchParams }) => Object.fromEntries(searchParams)),
        Array(2).fill({ projectKey: project, pullRequest: "17" }));
    assert.deepEqual(await readdir(join(fake.dir, "fixtures", "G1", "sonar")), ["gate.json", "hotspots.json", "issues.json", "measures.json"]);
    assert.deepEqual(fake.logs, [`G1: PR #17, SHA ${sha}; recorded 4 files`]);
    assertCleanup(fake);
    assert.deepEqual(events(fake.gitCalls, "remove")[0].slice(-2), ["--", worktree[5]]);
});

test("can clone the sample and pin the gate to the successful CE analysis ID", async (t) => {
    const fake = await fakeRecorder(t, { existing: false, fetchUrl: `ssh://git@github.com/P-aveen06/nightshift-todo-app.git`,
        pushUrl: "git@github.com:P-aveen06/nightshift-todo-app", routes: {
            "/api/project_pull_requests/list": () => new Response(null, { status: 404 }),
            "/api/ce/component": () => ({ current: { revision: sha, status: "SUCCESS", analysisId: "analysis-17" } }),
        } });
    assert.equal(await fake.run(), true);
    assert.deepEqual(fake.gitCalls[0], ["clone", "--no-checkout", "--", origin, join(fake.dir, ".cache", "nightshift-todo-app")]);
    assert.deepEqual(fake.delays, []);
    assert.deepEqual(Object.fromEntries(fake.requests[1].searchParams), { component: project, pullRequest: "17" });
    assert.deepEqual(Object.fromEntries(fake.requests[2].searchParams), { analysisId: "analysis-17" });
    assertCleanup(fake);
});

test("recording failure closes and deletes its draft and does not skip the next case", async (t) => {
    const fake = await fakeRecorder(t, { routes: {
        "/api/issues/search": (params) => params.get("pullRequest") === "17" ? new Response(token, { status: 403 }) : { issues: [] },
    } });
    assert.equal(await fake.run("--cases", "G1,G2"), false);
    assertCleanup(fake);
    assertCleanup(fake, 18, "refs/heads/eval/gk-g2-202701020804");
    assert.deepEqual(fake.logs, [`G1: PR #17, SHA ${sha}; Could not record Sonar fixtures.`,
        `G2: PR #18, SHA ${sha}; recorded 4 files`]);
});

test("times out at 15 minutes without recording a stale gate and still attempts both cleanup actions", async (t) => {
    const fake = await fakeRecorder(t, { failClose: true, routes: {
        "/api/project_pull_requests/list": () => pullList(stale),
        "/api/ce/component": () => ({ current: { status: "SUCCESS", revision: stale, analysisId: "old" } }),
    } });
    assert.equal(await fake.run(), false);
    assertCleanup(fake);
    assert.match(fake.logs[0], /Timed out after 15 minutes.+Could not close the draft PR/u);
    assert.ok(!fake.logs[0].includes(token));
    assert.deepEqual(fake.delays, Array(45).fill(20_000));
    assert.equal(fake.requests.filter(({ pathname }) => pathname === "/api/project_pull_requests/list").length, 45);
    assert.deepEqual(await readdir(join(fake.dir, "fixtures", "G1")), []);
});

test("finds and closes the draft if GitHub accepted the POST but the command failed", async (t) => {
    const fake = await fakeRecorder(t, { failCreate: true });
    assert.equal(await fake.run(), false);
    assertCleanup(fake);
    assert.ok(events(fake.ghCalls, "GET").some((argv) => argv.includes(`head=P-aveen06:${branch}`)));
    assert.deepEqual(fake.logs, [`G1: PR #17, SHA ${sha}; Could not open a draft PR.`]);
    assert.deepEqual(fake.requests, []);
});

test("local failure cleans the worktree without opening a PR or touching any remote branch", async (t) => {
    const fake = await fakeRecorder(t, { failCommit: true });
    assert.equal(await fake.run(), false);
    assert.match(fake.logs[0], /Could not commit the fixture patch/u);
    const [removal] = events(fake.gitCalls, "remove");
    assert.deepEqual(removal.slice(0, 4), ["worktree", "remove", "--force", "--"]);
    assert.deepEqual(events(fake.gitCalls, "branch"), [["branch", "-D", "--", branch]]);
    assert.deepEqual([events(fake.gitCalls, "push"), events(fake.ghCalls, "POST"), fake.requests], [[], [], []]);
});
