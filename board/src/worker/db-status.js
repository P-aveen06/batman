import { HttpError } from "./http.js";
import { todoCandidate } from "./db-claim.js";
import {
    closePauses, insertClosedPause, insertOpenPause, latestPauseEnd, openPause, readHarness, setHarnessState, touch,
} from "./db-spans.js";
import { canonicalIso } from "./time.js";

const OFFLINE_MS = 3 * 60_000;
const MIN_GAP_MS = 1000;

const ms = (value) => Date.parse(value);
const later = (a, b) => (a > b ? a : b);

// The harness state: never seen, offline (silent over 3 minutes), waiting (an open wait pause), else working or idle.
export function deriveHarness(row, pause, working, now) {
    const lastSeen = row?.last_seen_at ?? null;
    if (lastSeen === null) return { state: "unknown", code: null, resume_at: null, since: null, last_seen_at: null };
    if (ms(now) - ms(lastSeen) > OFFLINE_MS) {
        return { state: "offline", code: "offline", resume_at: null, since: lastSeen, last_seen_at: lastSeen };
    }
    if (pause && pause.code !== "offline") {
        return { state: "waiting", code: pause.code, resume_at: row.resume_at, since: pause.started_at, last_seen_at: lastSeen };
    }
    return { state: working ? "working" : "idle", code: null, resume_at: null, since: null, last_seen_at: lastSeen };
}

const workingCard = (db, now) => db.prepare(`
    SELECT task.id AS task_id, task.title, task.project_id, project.name AS project_name,
        module.title AS module_title, task."column" AS "column", task.stage_entered_at,
        EXISTS (SELECT 1 FROM tirion_sessions WHERE task_id = task.id AND ended_at IS NULL) AS tirion
    FROM leases AS lease
    JOIN tasks AS task ON task.id = lease.task_id
    JOIN projects AS project ON project.id = task.project_id
    LEFT JOIN modules AS module ON module.id = task.module_id
    WHERE lease.expires_at > ?1
    LIMIT 1
`).bind(now).first();

// The card a claim would pick after the leased one (ignoreId) finishes: a queued Build card first, then the To Do pick,
// ignoring the busy rule. The leased card counts as merged, so it is never the next card.
async function nextCard(db, ignoreId) {
    const { results } = await db.prepare("SELECT id FROM projects").all();
    const projects = JSON.stringify(results.map((row) => row.id));
    const queued = await db.prepare(`
        SELECT task.id FROM tasks AS task JOIN projects AS project ON project.id = task.project_id
        WHERE task."column" = 'build' AND task.run_status = 'queued' AND task.id IS NOT ?1
        ORDER BY project.last_started_at IS NOT NULL, project.last_started_at, project.position,
            task.attempt > 1 DESC, task.position, task.id
        LIMIT 1
    `).bind(ignoreId).first();
    const id = queued?.id ?? (await todoCandidate(db, projects, false, ignoreId).first())?.id;
    if (!id) return null;
    return db.prepare(`
        SELECT task.id AS task_id, task.title, task.project_id, project.name AS project_name,
            module.title AS module_title
        FROM tasks AS task JOIN projects AS project ON project.id = task.project_id
        LEFT JOIN modules AS module ON module.id = task.module_id WHERE task.id = ?
    `).bind(id).first();
}

export async function readStatus(db, now, quota) {
    const row = await readHarness(db);
    const pause = await openPause(db);
    const working = await workingCard(db, now);
    const next = await nextCard(db, working?.task_id ?? null);
    const waiting = await db.prepare(`
        SELECT COUNT(*) AS count FROM tasks AS task JOIN projects AS project ON project.id = task.project_id
        WHERE task."column" = 'todo' AND task.autopilot = 1 AND project.state = 'running'
    `).first();
    const needsYou = await db.prepare("SELECT COUNT(*) AS count FROM tasks WHERE run_status = 'needs_you'").first();
    const merged = await db.prepare("SELECT MAX(merged_at) AS last FROM tasks WHERE merged_at IS NOT NULL").first();
    return {
        harness: deriveHarness(row, pause, Boolean(working), now),
        working: working ? { ...working, tirion: Boolean(working.tirion) } : null,
        next: next ?? null,
        waiting_todo: waiting.count,
        needs_you: needsYou.count,
        last_merged_at: merged?.last ?? null,
        usage: { day: quota.day, used: quota.used, limit: quota.limit },
    };
}

// Keeps a time inside [low, high]; ISO strings in canonical form compare in time order.
export const clampTime = (value, low, high) => {
    const floor = low && value < low ? low : value;
    return floor > high ? high : floor;
};

async function waitingStatus(db, now, input) {
    const since = input.since ? canonicalIso(input.since) : null;
    const { prev } = await touch(db, now, { recordGap: since === null });
    const start = since ? clampTime(since, prev, now) : now;
    const open = await openPause(db);
    const statements = [];
    if (!open) statements.push(insertOpenPause(db, input.code, start));
    else if (open.code !== input.code) statements.push(closePauses(db, now), insertOpenPause(db, input.code, now));
    statements.push(setHarnessState(db, "waiting", {
        code: input.code, resumeAt: input.resume_at ? canonicalIso(input.resume_at) : null, detail: input.detail ?? null,
    }));
    await db.batch(statements);
}

async function runningStatus(db, now, input) {
    const since = input.since ? canonicalIso(input.since) : null;
    if (since && since > now) throw new HttpError(400, "since is later than now");
    const { recorded } = await touch(db, now, { recordGap: true });
    const open = await openPause(db);
    const statements = [];
    if (since && !open && !recorded) {
        const from = later(since, await latestPauseEnd(db) ?? since);
        if (ms(now) - ms(from) >= MIN_GAP_MS) statements.push(insertClosedPause(db, "offline", from, now));
    }
    statements.push(closePauses(db, now), setHarnessState(db, "running", { detail: input.detail ?? null }));
    await db.batch(statements);
}

export function applyStatus(db, now, input) {
    return input.state === "waiting" ? waitingStatus(db, now, input) : runningStatus(db, now, input);
}

