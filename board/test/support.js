import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import worker from "../src/worker/index.js";

export const bindings = {
    DB: env.DB,
    RUN_LIMIT_PER_DAY: "10",
    RUN_DAY_TZ: env.RUN_DAY_TZ,
    LEASE_MINUTES: env.LEASE_MINUTES,
    HARNESS_TOKEN: "test-only-token",
    BOARD_API_KEY: "test-only-board-key",
};

const RESET = [
    "DELETE FROM tirion_sessions",
    "DELETE FROM run_spans",
    "DELETE FROM leases",
    "DELETE FROM task_events",
    "DELETE FROM tasks",
    "DELETE FROM modules",
    "DELETE FROM projects WHERE id <> 'todo-app'",
    "DELETE FROM run_counter",
    "DELETE FROM harness_health",
    "UPDATE projects SET name = 'Todo app', description = '', repo = 'P-aveen06/nightshift-todo-app', state = 'paused', state_changed_at = NULL, last_started_at = NULL, integration_gate = NULL, main_gate = NULL, position = 1 WHERE id = 'todo-app'",
    "UPDATE harness_status SET state = 'running', code = NULL, resume_at = NULL, detail = NULL, last_seen_at = NULL WHERE id = 1",
];

export function useBoard() {
    beforeAll(() => applyD1Migrations(bindings.DB, env.TEST_MIGRATIONS));
    beforeEach(async () => {
        await bindings.DB.batch(RESET.map((sql) => bindings.DB.prepare(sql)));
        vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => vi.useRealTimers());
}

// Public writes send the board key unless a test says otherwise; harness calls send the harness token only when asked.
export function call(path, { method = "GET", body, auth, epoch, overrides, raw } = {}) {
    const headers = new Headers();
    const isPublicWrite = method !== "GET" && !path.startsWith("/harness");
    const defaultAuth = isPublicWrite ? bindings.BOARD_API_KEY : undefined;
    const selected = auth === undefined ? defaultAuth : auth;
    if (selected) headers.set("Authorization", `Bearer ${selected === true ? bindings.HARNESS_TOKEN : selected}`);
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

export function claimIn(projects, holder = "runner") {
    return harness("/claim", { body: { holder, projects } });
}

export async function project(id, fields = {}) {
    return expectJson(call("/projects", { method: "POST", body: { id, name: id, repo: `acme/${id}`, ...fields } }), 201);
}

export async function running(id) {
    return expectJson(call(`/projects/${id}`, { method: "PATCH", body: { state: "running" } }), 200);
}

export function moduleOf(projectId, body) {
    return expectJson(call(`/projects/${projectId}/modules`, { method: "POST", body }), 201);
}

export const subtask = (key, fields = {}) => ({ key, title: `Subtask ${key}`, ...fields });

// Takes a card that is queued in Build through Validation and Ship. Returns the merged card.
export async function mergeCard(claimed, projects = [claimed.task.project_id]) {
    await expectJson(result(claimed, "done"), 200);
    const validation = await expectJson(claimIn(projects), 200);
    await expectJson(result(validation, "done", { remarks: "Green" }), 200);
    const ship = await expectJson(claimIn(projects), 200);
    return expectJson(result(ship, "done", { pr_url: "https://example.test/pull/1", pr_number: 1 }), 200);
}

export const taskOf = (id) => expectJson(call(`/tasks/${id}`), 200);
export const usageOf = () => expectJson(call("/usage"), 200);

// Wraps D1 and sums rows_read. first() has no meta in D1, so it runs as all() and keeps the first row.
export function meteredDb(db = bindings.DB) {
    const meter = { rowsRead: 0 };
    const add = (result) => {
        meter.rowsRead += result?.meta?.rows_read ?? 0;
        return result;
    };
    const wrap = (statement) => ({
        inner: statement,
        bind: (...args) => wrap(statement.bind(...args)),
        all: async () => add(await statement.all()),
        run: async () => add(await statement.run()),
        first: async () => add(await statement.all()).results[0] ?? null,
    });
    const meteredDatabase = {
        prepare: (sql) => wrap(db.prepare(sql)),
        batch: async (statements) => (await db.batch(statements.map((statement) => statement.inner))).map(add),
    };
    return { database: meteredDatabase, meter };
}
