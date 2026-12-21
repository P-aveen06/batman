import { once } from "node:events";
import { createServer } from "node:http";

const services = {
    sonar: { path: "/sonar/api/authentication/validate", name: "SONAR_TOKEN", body: { valid: true } },
    github: { path: "/repos/fixture/example", name: "GITHUB_TOKEN", body: { permissions: { push: true } } },
    opencode: { path: "/console/api/v1/models", name: "OPENCODE_API_KEY", body: { "opencode-go": { models: {} } } },
};

export function routeHealthFetch(origin) {
    const fetch = globalThis.fetch;
    return (input, init) => {
        const url = new URL(input);
        const remote = ["api.github.com", "opencode.ai"].includes(url.hostname);
        return fetch(remote ? origin + url.pathname + url.search : input, init);
    };
}

export async function setupHealthApis(t) {
    const credentials = Object.fromEntries(Object.values(services).map(({ name }) => [name, `fake-health-${name.toLowerCase()}`]));
    const replies = { sonar: [], github: [], opencode: [] };
    const requests = [];
    const paths = Object.fromEntries(Object.entries(services).map(([service, { path }]) => [path, service]));
    const server = createServer((req, res) => {
        const service = paths[req.url];
        const target = services[service];
        requests.push(service);
        if (!target || req.method !== "GET" || req.headers.authorization !== `Bearer ${credentials[target.name]}`) {
            res.writeHead(400).end();
            return;
        }
        const reply = replies[service].shift();
        if (reply === "drop") {
            req.socket.destroy();
            return;
        }
        const { status = 200, body = target.body } = typeof reply === "number" ? { status: reply, body: credentials[target.name] } : reply ?? {};
        res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const url = `http://127.0.0.1:${server.address().port}`;
    return {
        url, requests, replies, fetch: routeHealthFetch(url),
        env: { ...credentials, SONAR_BASE_URL: `${url}/sonar/`, HARNESS_REPO_URL: "https://github.com/fixture/example.git" },
        secrets: Object.values(credentials),
    };
}
