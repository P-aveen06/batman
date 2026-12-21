import { environmentSecrets, safeError } from "./config.js";

const MARK_READY = `mutation MarkPullReady($id: ID!) {
    markPullRequestReadyForReview(input: { pullRequestId: $id }) {
        pullRequest { number isDraft url }
    }
}`;

export class GitHubError extends Error {
    constructor(status, message) {
        super(status === undefined ? `GitHub: ${message}` : `GitHub HTTP ${status}: ${message}`);
        this.name = "GitHubError";
        this.status = status;
    }
}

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

export function createGitHub({ token, repo, fetch = globalThis.fetch, apiUrl = "https://api.github.com" }) {
    const [, owner, name] = /^([\w-]+)\/([\w.-]+)$/u.exec(repo) ?? [];
    if (!name || name === "." || name === "..") throw new GitHubError(undefined, "Expected an owner/name repository");
    const root = apiRoot(apiUrl);
    const pulls = `repos/${owner}/${name}/pulls`;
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

    async function request(path, { method = "GET", body, query } = {}) {
        const url = new URL(path, root);
        if (query) url.search = new URLSearchParams(query);
        if ([token, auth].some((secret) => secret && (url.href.includes(secret) || url.href.includes(encodeURIComponent(secret))))) {
            throw new GitHubError(undefined, "Credential is not permitted in the API URL");
        }
        let response;
        try {
            response = await fetch(url.href, {
                method, redirect: "error", headers: body ? { ...headers, "Content-Type": "application/json" } : { ...headers },
                ...(body ? { body: JSON.stringify(body) } : {}),
            });
        } catch {
            throw new GitHubError(undefined, "Request failed");
        }
        const { status } = response;
        let data;
        try {
            data = await response.json();
        } catch {
            throw new GitHubError(status, "Invalid JSON response");
        }
        if (!response.ok || (path === "graphql" && data?.errors?.length)) {
            throw new GitHubError(status, apiMessage(data, secrets, "Request rejected"));
        }
        return { status, data };
    }

    return {
        async findPull({ branch }) {
            const { data, status } = await request(pulls, { query: { state: "open", head: `${owner}:${branch}` } });
            if (!Array.isArray(data)) throw new GitHubError(status, "Invalid pull list response");
            return data[0] ?? null;
        },
        async openDraftPull({ branch, base, title, body }) {
            const result = await request(pulls, { method: "POST", body: { head: branch, base, title, body, draft: true } });
            return result.data;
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
                throw new GitHubError(pull.status, "Invalid pull response for marking ready");
            }
            const { data, status } = await request("graphql", { method: "POST", body: { query: MARK_READY, variables: { id } } });
            const ready = data?.data?.markPullRequestReadyForReview?.pullRequest;
            if (ready?.isDraft !== false) throw new GitHubError(status, "Invalid mark-ready response");
            return ready;
        },
    };
}
