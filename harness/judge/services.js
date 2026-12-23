import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { branchSha, diffOf, squashMerge } from "./demo-repo.js";
import { bareRepo, OWNER, repoOf } from "./settings.js";

// SIMULATED: these stand in for GitHub's pull requests and for SonarQube's analysis. The branches, commits and merges are
// real Git work in a repo on this computer. The quality gate is not: it always passes, because nothing is analysed.
const ANALYSIS_MS = 8_000;

class NotFoundError extends Error {
    status = 404;
}

function openStore(dir) {
    const file = join(dir, "pull-requests.json");
    const pulls = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
    return {
        pulls,
        save() {
            mkdirSync(dir, { recursive: true });
            writeFileSync(`${file}.tmp`, JSON.stringify(pulls));
            renameSync(`${file}.tmp`, file);
        },
    };
}

export function createServices({ dir, address, analysisMs = ANALYSIS_MS, now = Date.now }) {
    const { pulls, save } = openStore(dir);
    const seen = new Map();
    const repo = (id) => bareRepo(dir, id);

    async function view(pull) {
        const sha = pull.merged ? pull.headSha : await branchSha(repo(pull.project), pull.head);
        const { number, title, body, draft, merged, merged_at, merge_commit_sha } = pull;
        return {
            number, title, body, draft, merged, merged_at, merge_commit_sha, node_id: `${pull.project}/${number}`,
            html_url: `${address}/${repoOf(pull.project)}/pull/${number}`, state: merged ? "closed" : "open",
            head: { ref: pull.head, sha }, base: { ref: pull.base }, mergeable: true, changed_files: pull.files ?? 0,
        };
    }

    function find(project, number) {
        const pull = pulls.find((item) => item.project === project && item.number === Number(number));
        if (!pull) throw new NotFoundError("Not Found");
        return pull;
    }

    async function list(project, query) {
        const head = query.get("head")?.split(":")[1];
        const base = query.get("base");
        const closed = query.get("state") === "closed";
        const matches = pulls.filter((pull) => pull.project === project && Boolean(pull.merged) === closed &&
            (!head || pull.head === head) && (!base || pull.base === base));
        return Promise.all(matches.map(view));
    }

    async function open(project, { head, base, title, body, draft }) {
        const number = pulls.filter((pull) => pull.project === project).length + 1;
        const baseSha = await branchSha(repo(project), base);
        const pull = { project, number, head, base, title, body, draft: draft === true, merged: false, baseSha };
        pulls.push(pull);
        save();
        return view(pull);
    }

    async function merge(pull, title) {
        const headSha = await branchSha(repo(pull.project), pull.head);
        const sha = await squashMerge(repo(pull.project), { base: pull.base, head: pull.head, title });
        if (!sha) return { status: 409, body: { message: "The base branch was changed" } };
        Object.assign(pull, { merged: true, merged_at: new Date(now()).toISOString(), merge_commit_sha: sha, headSha });
        save();
        return { status: 200, body: { sha, merged: true } };
    }

    async function onePull(method, project, number, action, body) {
        const pull = find(project, number);
        if (action === "merge" && method === "PUT") return merge(pull, body.commit_title);
        if (method === "PATCH") {
            Object.assign(pull, { title: body.title, body: body.body });
            save();
        }
        return { status: 200, body: await view(pull) };
    }

    // markPullRequestReadyForReview is the only GraphQL call the harness makes.
    function markReady({ variables }) {
        const [project, number] = variables.id.split("/");
        find(project, number).draft = false;
        save();
        return { data: { markPullRequestReadyForReview: { pullRequest: { number: Number(number), isDraft: false } } } };
    }

    async function github(method, path, query, body) {
        if (path === "/graphql") return { status: 200, body: markReady(body) };
        const [, repos, owner, project, kind, number, action] = path.split("/");
        if (repos !== "repos" || owner !== OWNER) throw new NotFoundError("Not Found");
        if (kind === "actions") return { status: 200, body: { workflow_runs: [] } };
        if (kind !== "pulls") throw new NotFoundError("Not Found");
        if (number) return onePull(method, project, number, action, body);
        if (method === "POST") return { status: 201, body: await open(project, body) };
        return { status: 200, body: await list(project, query) };
    }

    // An analysis takes a few seconds, counted from the first time the harness asks about a commit.
    function analysed(sha) {
        if (!seen.has(sha)) seen.set(sha, now());
        return now() - seen.get(sha) >= analysisMs;
    }

    async function analyses(project) {
        const views = await list(project, new URLSearchParams());
        return views.filter(({ head }) => head.sha && analysed(head.sha)).map(({ number, head }) => ({
            key: String(number), commit: { sha: head.sha }, status: { qualityGateStatus: "OK" },
        }));
    }

    async function sonar(path, query) {
        switch (path) {
            case "/api/project_pull_requests/list": return { status: 200, body: { pullRequests: await analyses(query.get("project")) } };
            case "/api/qualitygates/project_status": return { status: 200, body: { projectStatus: { status: "OK", conditions: [] } } };
            case "/api/issues/search": return { status: 200, body: { issues: [], total: 0 } };
            case "/api/hotspots/search": return { status: 200, body: { hotspots: [] } };
            case "/api/measures/component_tree": return { status: 200, body: { components: [] } };
            default: throw new NotFoundError("Not Found");
        }
    }

    async function pullPage(project, number) {
        const pull = find(project, number);
        const head = pull.headSha ?? await branchSha(repo(project), pull.head);
        return { ...await view(pull), diff: await diffOf(repo(project), pull.baseSha, head) };
    }

    return { github, sonar, pullPage };
}
