import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import worker from "../src/worker/index.js";

const bindings = {
    DB: env.DB,
    RUN_LIMIT_PER_DAY: env.RUN_LIMIT_PER_DAY,
    RUN_DAY_TZ: env.RUN_DAY_TZ,
    LEASE_MINUTES: env.LEASE_MINUTES,
    HARNESS_TOKEN: "test-only-token",
};

export function useBoard() {
    beforeAll(() => applyD1Migrations(bindings.DB, env.TEST_MIGRATIONS));
    beforeEach(async () => {
        await bindings.DB.batch([
            bindings.DB.prepare("DELETE FROM leases"),
            bindings.DB.prepare("DELETE FROM task_events"),
            bindings.DB.prepare("DELETE FROM tasks"),
            bindings.DB.prepare("DELETE FROM run_counter"),
            bindings.DB.prepare("DELETE FROM harness_health"),
        ]);
        vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => vi.useRealTimers());
}

export function call(path, { method = "GET", body, auth, epoch, overrides, raw } = {}) {
    const headers = new Headers();
    if (auth) headers.set("Authorization", `Bearer ${auth === true ? bindings.HARNESS_TOKEN : auth}`);
    if (epoch) headers.set("X-Lease-Epoch", epoch);
    const request = new Request(`https://board.test/api${path}`, { method, headers, body: raw ?? JSON.stringify(body) });
    return worker.fetch(request, { ...bindings, ...overrides });
}

export async function expectJson(response, status) {
    const received = await response;
    const data = await received.json();
    expect(received.status, JSON.stringify(data)).toBe(status);
    return data;
}

export function create(title, fields) {
    return expectJson(call("/tasks", { method: "POST", body: { title, ...fields } }), 201);
}

export function move(id, to, position) {
    return call(`/tasks/${id}/move`, { method: "POST", body: { to, position } });
}

export function harness(path, options) {
    return call(`/harness${path}`, { method: "POST", auth: true, ...options });
}

export function claim(holder = "runner") {
    return harness("/claim", { body: { holder } });
}

// Seed a lease without pickup/move events for tests that isolate journal behavior.
export async function seedBuildLease(taskId) {
    const epoch = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + Number(bindings.LEASE_MINUTES) * 60_000).toISOString();
    await bindings.DB.prepare(`
        INSERT INTO leases (task_id, holder, job, epoch_id, expires_at) VALUES (?, 'runner', 'build', ?, ?)
    `).bind(taskId, epoch, expiresAt).run();
    return epoch;
}

export function result(claimed, outcome, fields) {
    const { job, epoch_id } = claimed.lease;
    return harness(`/tasks/${claimed.task.id}/result`, {
        epoch: epoch_id,
        body: { job, outcome, idempotency_key: `result:${epoch_id}`, ...fields },
    });
}

export function setTime(iso) {
    vi.setSystemTime(new Date(iso));
}
