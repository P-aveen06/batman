import { conflict, notFound } from "./http.js";
import { canonicalIso } from "./time.js";

export function sessionView(row) {
    const parse = (value) => (value == null ? null : JSON.parse(value));
    return {
        session_id: row.session_id,
        task_id: row.task_id,
        task_title: row.task_title,
        project_id: row.project_id,
        attempt: row.attempt,
        purpose: row.purpose,
        model: row.model ?? null,
        started_at: row.started_at,
        ended_at: row.ended_at ?? null,
        result: row.result ?? null,
        tokens: parse(row.tokens),
        estimated_usd: row.estimated_usd ?? null,
        actions: parse(row.actions),
        files_changed: row.files_changed ?? null,
        summary: row.summary ?? null,
    };
}

const SESSION_SELECT = `
    SELECT session.*, task.title AS task_title FROM tirion_sessions AS session
    JOIN tasks AS task ON task.id = session.task_id
`;

export async function sessionsOfTask(db, taskId) {
    const { results } = await db.prepare(`${SESSION_SELECT} WHERE session.task_id = ? ORDER BY session.started_at DESC`)
        .bind(taskId).all();
    return results.map(sessionView);
}

export async function sessionsForRunLog(db, { projectId, from, to }) {
    const { results } = await db.prepare(`
        ${SESSION_SELECT}
        WHERE (?1 IS NULL OR session.project_id = ?1) AND (?2 IS NULL OR session.started_at >= ?2)
            AND (?3 IS NULL OR session.started_at < ?3)
        ORDER BY session.started_at DESC
    `).bind(projectId ?? null, from ?? null, to ?? null).all();
    return results.map(sessionView);
}

// A repeat post fills in what is missing or newer; a session belonging to another task is refused.
export async function saveSession(db, task, input) {
    const owner = await db.prepare("SELECT task_id FROM tirion_sessions WHERE session_id = ?")
        .bind(input.session_id).first();
    if (owner && owner.task_id !== task.id) throw conflict("This session belongs to another task");
    const started = canonicalIso(input.started_at);
    const ended = input.ended_at ? canonicalIso(input.ended_at) : null;
    await db.prepare(`
        INSERT INTO tirion_sessions (session_id, task_id, project_id, attempt, purpose, model, started_at, ended_at,
            result, tokens, estimated_usd, actions, files_changed, summary)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
        ON CONFLICT (session_id) DO UPDATE SET
            model = COALESCE(excluded.model, tirion_sessions.model),
            ended_at = COALESCE(excluded.ended_at, tirion_sessions.ended_at),
            result = COALESCE(excluded.result, tirion_sessions.result),
            tokens = COALESCE(excluded.tokens, tirion_sessions.tokens),
            estimated_usd = COALESCE(excluded.estimated_usd, tirion_sessions.estimated_usd),
            actions = COALESCE(excluded.actions, tirion_sessions.actions),
            files_changed = COALESCE(excluded.files_changed, tirion_sessions.files_changed),
            summary = COALESCE(excluded.summary, tirion_sessions.summary)
        WHERE tirion_sessions.task_id = excluded.task_id
    `).bind(input.session_id, task.id, task.project_id, input.attempt, input.purpose, input.model ?? null,
        started, ended, input.result ?? null, input.tokens ? JSON.stringify(input.tokens) : null,
        input.estimated_usd ?? null, input.actions ? JSON.stringify(input.actions) : null,
        input.files_changed ?? null, input.summary ?? null).run();
    const row = await db.prepare(`${SESSION_SELECT} WHERE session.session_id = ?`).bind(input.session_id).first();
    if (!row) throw notFound("Session not found");
    return sessionView(row);
}
