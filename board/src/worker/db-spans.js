import { canonicalIso, minutesBefore, MINUTE_MS, shiftIso } from "./time.js";

export const OFFLINE_AFTER_MINUTES = 3;
const LAST_SEEN_WRITE_MS = MINUTE_MS;

// Closes a work span and, in the same batch, any Tirion session still open under it.
// A guard keeps the span open when the transition or lease it belongs to did not apply.
export function closeWorkStatements(db, { epoch, endedAt, outcome, taskId = null, revision = null }) {
    return [
        db.prepare(`
            UPDATE run_spans SET ended_at = MAX(started_at, ?1), outcome = ?2
            WHERE epoch_id = ?3 AND kind = 'work' AND ended_at IS NULL
                AND (?4 IS NULL OR EXISTS (SELECT 1 FROM tasks WHERE id = ?5 AND revision = ?4))
        `).bind(endedAt, outcome, epoch, revision, taskId),
        db.prepare(`
            UPDATE tirion_sessions SET ended_at = (SELECT ended_at FROM run_spans WHERE epoch_id = ?1),
                result = 'interrupted'
            WHERE ended_at IS NULL
                AND task_id = (SELECT task_id FROM run_spans WHERE epoch_id = ?1)
                AND started_at >= (SELECT started_at FROM run_spans WHERE epoch_id = ?1)
                AND EXISTS (SELECT 1 FROM run_spans WHERE epoch_id = ?1 AND ended_at = ?2)
        `).bind(epoch, endedAt),
    ];
}

// Ends a work span whose lease expired at its last heartbeat (lease expiry minus the lease length).
export function expireWorkStatements(db, lease, leaseMinutes) {
    return closeWorkStatements(db, {
        epoch: lease.epoch_id,
        endedAt: minutesBefore(lease.expires_at, leaseMinutes),
        outcome: "expired",
    });
}

export async function readHarness(db) {
    return db.prepare("SELECT * FROM harness_status WHERE id = 1").first();
}

export async function openPause(db) {
    return db.prepare("SELECT id, code, started_at FROM run_spans WHERE kind = 'pause' AND ended_at IS NULL").first();
}

export const closePauses = (db, now) => db.prepare(`
    UPDATE run_spans SET ended_at = ?1 WHERE kind = 'pause' AND ended_at IS NULL
`).bind(now);

export const insertOpenPause = (db, code, startedAt) => db.prepare(`
    INSERT INTO run_spans (id, kind, code, started_at) VALUES (?1, 'pause', ?2, ?3)
    ON CONFLICT DO NOTHING
`).bind(crypto.randomUUID(), code, startedAt);

export const insertClosedPause = (db, code, startedAt, endedAt) => db.prepare(`
    INSERT INTO run_spans (id, kind, code, started_at, ended_at) VALUES (?1, 'pause', ?2, ?3, ?4)
`).bind(crypto.randomUUID(), code, startedAt, endedAt);

export const setHarnessState = (db, state, { code = null, resumeAt = null, detail = null } = {}) => db.prepare(`
    INSERT INTO harness_status (id, state, code, resume_at, detail) VALUES (1, ?1, ?2, ?3, ?4)
    ON CONFLICT (id) DO UPDATE SET state = excluded.state, code = excluded.code,
        resume_at = excluded.resume_at, detail = excluded.detail
`).bind(state, code, resumeAt, detail);

// Records the sign of life. The read and both writes sit in one batch, and each write is guarded by the
// last-seen value it read, so two parallel calls cannot both record the same silence.
export async function touch(db, now, { recordGap = true } = {}) {
    const row = await readHarness(db);
    const prev = row?.last_seen_at ?? null;
    const gap = prev !== null && prev < shiftIso(now, -OFFLINE_AFTER_MINUTES * MINUTE_MS);
    const throttle = shiftIso(now, -LAST_SEEN_WRITE_MS);
    const [recorded, seen] = await db.batch([
        db.prepare(`
            INSERT INTO run_spans (id, kind, code, started_at, ended_at)
            SELECT ?1, 'pause', 'offline', ?2, ?3
            WHERE ?4 = 1 AND (SELECT last_seen_at FROM harness_status WHERE id = 1) IS ?2
                AND NOT EXISTS (SELECT 1 FROM run_spans WHERE kind = 'pause' AND ended_at IS NULL)
        `).bind(crypto.randomUUID(), prev, now, Number(recordGap && gap)),
        db.prepare(`
            UPDATE harness_status SET last_seen_at = ?1
            WHERE id = 1 AND last_seen_at IS ?2 AND (last_seen_at IS NULL OR last_seen_at <= ?3)
        `).bind(now, prev, throttle),
    ]);
    return { prev, gap, recorded: recorded.meta.changes > 0, seen: seen.meta.changes > 0 };
}

export async function latestPauseEnd(db) {
    const row = await db.prepare(`
        SELECT MAX(ended_at) AS ended FROM run_spans WHERE kind = 'pause' AND ended_at IS NOT NULL
    `).first();
    return row?.ended ?? null;
}

export const canonical = (value) => (value == null ? null : canonicalIso(value));
