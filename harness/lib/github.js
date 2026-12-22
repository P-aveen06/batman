import { environmentSecrets, safeError } from "./config.js";

const MARK_READY = `mutation MarkPullReady($id: ID!) {
    markPullRequestReadyForReview(input: { pullRequestId: $id }) {
        pullRequest { number isDraft url }
    }
}`;
const LOG_BYTES = 2 * 1024 * 1024;
const LOG_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;
const REDIRECTS = [301, 302, 303, 307, 308];
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export class MergeRejectedError extends Error {
    constructor(status) {
        super(status ? `GitHub merge rejected (${status})` : "GitHub merge rejected");
        this.name = "MergeRejectedError";
        this.status = status;
        this.failureKind = null;
        this.source = "github";
    }
}

export class GitHubError extends Error {
    constructor(status, message, failureKind = null) {
        super(status === undefined ? `GitHub: ${message}` : `GitHub HTTP ${status}: ${message}`);
        this.name = "GitHubError";
        this.status = status;
        this.failureKind = failureKind;
        this.source = "github";
    }
}

// A server error is worth another try. A rate limit is an outage: GitHub asks for a wait, not a quick retry.
function githubKind(status, message = "") {
    if (status === 429 || (status === 403 && /rate limit/iu.test(message))) return "outage";
    return status >= 500 ? "transient" : null;
}

const statusError = (status, message) => new GitHubError(status, message, githubKind(status, message));

function apiRoot(apiUrl) {
    try {
        const url = new URL(apiUrl);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
            throw new Error();
        }
        url.pathname = `${url.pathname.replace(/(?<!\/)\/+$/u, "")}/`;
        return url;
    } catch {
        throw new GitHubError(undefined, "Invalid API URL");
    }
}

function apiMessage(data, secrets, fallback) {
    const messages = [data?.message, ...(Array.isArray(data?.errors) ? data.errors.map((error) => error?.message) : [])]
        .filter((message) => typeof message === "string" && message.trim());
    return messages.length ? messages.map((message) => safeError(message, secrets)).join("; ") : fallback;
}

async function readCapped(body, max) {
    if (!body) return "";
    const chunks = [];
    let size = 0;
    for await (const chunk of body) {
        chunks.push(chunk);
        size += chunk.byteLength;
        if (size >= max) break;
    }
    return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

export function createGitHub({
    token, repo, fetch = globalThis.fetch, apiUrl = "https://api.github.com", baseBranch = "main", integrationBranch = "agent/integration",
    logTimeoutMs = LOG_TIMEOUT_MS, requestTimeoutMs = REQUEST_TIMEOUT_MS,
}) {
    const [, owner, name] = /^([\w-]+)\/([\w.-]+)$/u.exec(repo) ?? [];
    if (!name || name === "." || name === "..") throw new GitHubError(undefined, "Expected an owner/name repository");
    const root = apiRoot(apiUrl);
    const pulls = `repos/${owner}/${name}/pulls`;
    const actions = `repos/${owner}/${name}/actions`;
    const auth = token?.trim();
    const secrets = [token, auth, ...environmentSecrets()];
    const headers = {
        Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    };

    function pullPath(number) {
        if (!/^[1-9]\d*$/u.test(String(number))) throw new GitHubError(undefined, "Invalid pull request number");
        return `${pulls}/${number}`;
    }

    function idPath(value, label) {
        if (!/^[1-9]\d*$/u.test(String(value))) throw new GitHubError(undefined, `Invalid ${label}`);
        return String(value);
    }

    function credentialIn(href) {
        return [token, auth].some((secret) => secret && (href.includes(secret) || href.includes(encodeURIComponent(secret))));
    }

    function requestUrl(path, query) {
        const url = new URL(path, root);
        if (query) url.search = new URLSearchParams(query);
        if (credentialIn(url.href)) throw new GitHubError(undefined, "Credential is not permitted in the API URL");
        return url;
    }

    async function send(href, init) {
        try {
            return await fetch(href, init);
        } catch {
            throw new GitHubError(undefined, "Request failed", "transient");
        }
    }

    function logLocation(location, base) {
        let target;
        try {
            target = new URL(location, base);
        } catch {
            throw new GitHubError(undefined, "Invalid job log redirect");
        }
        const secure = target.protocol === "https:" || (target.protocol === "http:" && LOOPBACK.includes(target.hostname));
        if (!secure || target.username || target.password) throw new GitHubError(undefined, "Job log redirect must use https");
        if (credentialIn(target.href)) throw new GitHubError(undefined, "Credential is not permitted in the log URL");
        return target;
    }

    async function request(path, { method = "GET", body, query, signal } = {}) {
        const url = requestUrl(path, query);
        const timeout = AbortSignal.timeout(requestTimeoutMs);
        const response = await send(url.href, {
            method, redirect: "error", headers: body ? { ...headers, "Content-Type": "application/json" } : { ...headers },
            ...(body ? { body: JSON.stringify(body) } : {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const { status } = response;
        let data;
        try {
            data = await response.json();
        } catch {
            // A body that stalls past the timeout is a failed request, as if it had never answered.
            if (timeout.aborted) throw new GitHubError(undefined, "Request failed", "transient");
            throw statusError(status, "Invalid JSON response");
        }
        if (!response.ok || (path === "graphql" && data?.errors?.length)) {
            throw statusError(status, apiMessage(data, secrets, "Request rejected"));
        }
        return { status, data };
    }

    return {
        async findPull({ branch, base }) {
            const { data, status } = await request(pulls, { query: { state: "open", head: `${owner}:${branch}` } });
            if (!Array.isArray(data)) throw statusError(status, "Invalid pull list response");
            return data.find((pull) => !base || pull.base?.ref === base) ?? null;
        },
        async openPull({ head, base, title, body, draft = false }) {
            const result = await request(pulls, { method: "POST", body: { head, base, title, body, draft } });
            return result.data;
        },
        async openDraftPull({ branch, base, title, body }) {
            return this.openPull({ head: branch, base, title, body, draft: true });
        },
        async mergePull({ number, sha, title }) {
            const pull = await request(pullPath(number));
            if (pull.data?.merged) return { merge_commit_sha: pull.data.merge_commit_sha };
            // Agents never merge into the base branch: only card PRs whose base is the integration branch.
            if (pull.data?.base?.ref === baseBranch || pull.data?.base?.ref !== integrationBranch) {
                throw new GitHubError(undefined, "Refusing to merge pull request outside the integration branch");
            }
            try {
                const result = await request(`${pullPath(number)}/merge`, { method: "PUT", body: { merge_method: "squash", sha, commit_title: title } });
                return result.data;
            } catch (error) {
                if (error instanceof GitHubError && [405, 409].includes(error.status)) throw new MergeRejectedError(error.status);
                throw error;
            }
        },
        async listMergedInto({ base, since }) {
            const merged = [];
            for (let page = 1; page <= 10; page++) {
                const { data, status } = await request(pulls, { query: { state: "closed", base, sort: "updated", direction: "desc", per_page: "100", page: String(page) } });
                if (!Array.isArray(data)) throw statusError(status, "Invalid pull list response");
                const cutoff = since ? Date.parse(since) : -Infinity;
                const rows = data.filter((pull) => pull.base?.ref === base && pull.merged_at && Date.parse(pull.merged_at) >= cutoff);
                merged.push(...rows);
                if (data.length < 100) break;
            }
            return merged.sort((a, b) => Date.parse(b.merged_at) - Date.parse(a.merged_at)).slice(0, 100);
        },
        async getPull({ number, signal }) { return (await request(pullPath(number), { signal })).data; },
        async listRunsForSha({ sha, signal }) {
            const { data, status } = await request(`${actions}/runs`, { query: { head_sha: sha, event: "pull_request", per_page: "100" }, signal });
            if (!Array.isArray(data?.workflow_runs)) throw statusError(status, "Invalid workflow run list response");
            return data.workflow_runs;
        },
        async listJobs({ runId, signal }) {
            const { data, status } = await request(`${actions}/runs/${idPath(runId, "run id")}/jobs`, { query: { filter: "latest", per_page: "100" }, signal });
            if (!Array.isArray(data?.jobs)) throw statusError(status, "Invalid job list response");
            return data.jobs;
        },
        // The API redirects to a download host. The token stays with the API request only, and the download is capped and timed.
        async jobLog({ jobId, signal }) {
            const deadline = AbortSignal.timeout(logTimeoutMs);
            const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
            const url = requestUrl(`${actions}/jobs/${idPath(jobId, "job id")}/logs`);
            const first = await send(url.href, { method: "GET", redirect: "manual", headers: { ...headers }, signal: active });
            const location = first.headers.get("location");
            void first.body?.cancel().catch(() => {});
            if (!REDIRECTS.includes(first.status) || !location) throw statusError(first.status, "Job log was not redirected");
            const download = await send(logLocation(location, url).href, { method: "GET", redirect: "manual", signal: active });
            if (!download.ok) {
                void download.body?.cancel().catch(() => {});
                throw statusError(download.status, "Job log download rejected");
            }
            return readCapped(download.body, LOG_BYTES);
        },
        async updatePull({ number, title, body }) {
            const result = await request(pullPath(number), { method: "PATCH", body: { title, body } });
            return result.data;
        },
        async markReady({ number }) {
            const pull = await request(pullPath(number));
            if (pull.data?.draft === false) return pull.data;
            const id = pull.data?.node_id;
            if (pull.data?.draft !== true || typeof id !== "string" || !id) {
                throw statusError(pull.status, "Invalid pull response for marking ready");
            }
            const { data, status } = await request("graphql", { method: "POST", body: { query: MARK_READY, variables: { id } } });
            const ready = data?.data?.markPullRequestReadyForReview?.pullRequest;
            if (ready?.isDraft !== false) throw statusError(status, "Invalid mark-ready response");
            return ready;
        },
    };
}
