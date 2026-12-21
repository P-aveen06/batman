import assert from "node:assert/strict";
import test from "node:test";
import { readHarnessConfig } from "../lib/config.js";
import { createHealthCheck } from "../lib/health.js";
import { setupHealthApis } from "./fixtures/health-support.js";

async function setup(t) {
    const api = await setupHealthApis(t);
    const config = readHarnessConfig({ ...api.env, BOARD_URL: api.url, HARNESS_TOKEN: "test-harness-token" });
    const delays = [];
    const check = createHealthCheck(config, {
        fetch: api.fetch, openCode: { apiKey: api.env.OPENCODE_API_KEY },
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
