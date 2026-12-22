// Pure run-log maths. Times are ISO strings in, ISO strings out; durations are milliseconds.
const OFFLINE_MS = 3 * 60_000;
const CUT_OUTCOMES = new Set(["waiting", "expired"]);
const iso = (time) => new Date(time).toISOString();
const ms = (value) => Date.parse(value);
const sumMs = (items) => items.reduce((sum, item) => sum + item.end - item.start, 0);
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

// An open work span runs to now while its lease is live, else to its last heartbeat (lease expiry minus the lease length).
function workIntervals(spans, leases, now, leaseMinutes, titles) {
    const leaseByEpoch = new Map(leases.map((lease) => [lease.epoch_id, lease]));
    return spans.filter((span) => span.kind === "work").map((span) => {
        const start = ms(span.started_at);
        const title = titles.get(span.task_id)?.title ?? null;
        if (span.ended_at) return { ...span, title, start, end: ms(span.ended_at), open: false };
        const lease = leaseByEpoch.get(span.epoch_id);
        if (lease && ms(lease.expires_at) > now) return { ...span, title, start, end: now, open: true };
        const heartbeat = lease ? ms(lease.expires_at) - leaseMinutes * 60_000 : start;
        return { ...span, title, start, end: Math.max(start, heartbeat), open: false, outcome: "expired" };
    });
}

// An open pause runs to now. A harness silent for over three minutes, with no open pause, gets an open offline pause.
function pauseIntervals(spans, lastSeen, now) {
    const pauses = spans.filter((span) => span.kind === "pause").map((span) => ({
        code: span.code,
        start: ms(span.started_at),
        end: span.ended_at ? ms(span.ended_at) : now,
        closed: Boolean(span.ended_at),
    }));
    const hasOpen = pauses.some((pause) => !pause.closed);
    if (lastSeen !== null && now - lastSeen > OFFLINE_MS && !hasOpen) {
        pauses.push({ code: "offline", start: lastSeen, end: now, closed: false });
    }
    return pauses;
}

// Clips a range to `from`; a range that ends before it is dropped (null).
function clip(range, from) {
    if (from === null) return range;
    if (range.end <= from) return null;
    return { ...range, start: Math.max(range.start, from) };
}

// The parts of a work interval that no pause covers.
function subtract(work, pauses) {
    const pieces = [];
    let cursor = work.start;
    for (const pause of pauses) {
        if (pause.end <= cursor) continue;
        if (pause.start >= work.end) break;
        if (pause.start > cursor) pieces.push({ start: cursor, end: pause.start, work });
        cursor = Math.max(cursor, pause.end);
    }
    if (cursor < work.end) pieces.push({ start: cursor, end: work.end, work });
    return pieces;
}

function playedPieces(works, pauses) {
    return works.flatMap((work) => subtract(work, pauses)).filter((piece) => piece.end > piece.start)
        .sort((a, b) => a.start - b.start);
}

// Pieces stay in one stretch until a pause sits between them.
function stretchesOf(pieces, pauses) {
    const groups = [];
    for (const piece of pieces) {
        const last = groups.at(-1);
        const split = last && pauses.some((pause) => pause.end > pause.start &&
            pause.start <= piece.start && pause.end >= last.end);
        if (!last || split) groups.push({ pieces: [piece], start: piece.start, end: piece.end });
        else {
            last.pieces.push(piece);
            last.end = Math.max(last.end, piece.end);
        }
    }
    return groups;
}

// The task whose work span was open when the pause began, or whose span was cut just before it.
function during(pauseStart, works) {
    const open = works.filter((work) => work.start <= pauseStart && (work.open || work.end > pauseStart));
    const cut = works.filter((work) => CUT_OUTCOMES.has(work.outcome) && work.end <= pauseStart);
    const span = open.at(-1) ?? cut.sort((a, b) => a.end - b.end).at(-1);
    return span ? { task_id: span.task_id, title: span.title, project_id: span.project_id } : null;
}

function stretchEntry(group, works, tasks) {
    const played = sumMs(group.pieces);
    // A pause can cut an open span. Only the piece that reaches the span's end is still going.
    const current = group.pieces.filter(({ work, end }) => work.open && end === work.end).at(-1)?.work;
    const endedHere = works.filter((work) => ["merged", "needs_you"].includes(work.outcome) && !work.open &&
        work.end >= group.start && work.end <= group.end);
    return {
        played,
        entry: {
            kind: "work",
            started_at: iso(group.start),
            ended_at: current ? null : iso(group.end),
            played_ms: played,
            tasks: endedHere.map((work) => ({
                task_id: work.task_id, title: tasks.get(work.task_id)?.title ?? null,
                project_id: work.project_id, outcome: work.outcome, at: iso(work.end),
            })),
            current: current ? { task_id: current.task_id, title: current.title, project_id: current.project_id } : null,
        },
    };
}

// The card's current state, so the row agrees with the board; only an open span means building.
function taskOutcome(task, building) {
    if (building) return "building";
    if (task?.run_status === "needs_you") return "needs_you";
    if (task?.column === "on_hold") return "on_hold";
    if (task?.column === "todo") return "todo";
    if (task?.merged_at) return "merged";
    return "queued";
}

function taskRows(works, pieces, pauses, tasks, now) {
    const ids = [...new Set(works.map((work) => work.task_id))];
    const rows = ids.map((id) => {
        const mine = works.filter((work) => work.task_id === id).sort((a, b) => a.start - b.start);
        const latest = mine.at(-1);
        const task = tasks.get(id);
        const started = mine[0].start;
        const ended = mine.some((work) => work.open) ? null : Math.max(...mine.map((work) => work.end));
        const windowEnd = ended ?? now;
        return {
            start: started,
            row: {
                task_id: id,
                title: task?.title ?? null,
                module_title: task?.module_title ?? null,
                project_id: task?.project_id ?? latest.project_id,
                started_at: iso(started),
                ended_at: ended === null ? null : iso(ended),
                played_ms: sumMs(pieces.filter((piece) => piece.work.task_id === id)),
                unplugged_ms: pauses.reduce((sum, pause) => sum + overlap(started, windowEnd, pause.start, pause.end), 0),
                attempt: latest.attempt,
                outcome: taskOutcome(task, mine.some((work) => work.open)),
            },
        };
    });
    return rows.sort((a, b) => b.start - a.start).map(({ row }) => row);
}

function projectRows(projects, pieces, merged, works) {
    return projects.map((project) => {
        const mine = merged.filter((task) => task.project_id === project.id);
        const measured = mine.filter((task) => works.some((work) => work.task_id === task.id));
        const playedOf = (task) => sumMs(pieces.filter((piece) => piece.work.task_id === task.id));
        const average = measured.length === 0 ? null
            : Math.round(measured.reduce((sum, task) => sum + playedOf(task), 0) / measured.length);
        return {
            id: project.id,
            name: project.name,
            state: project.state,
            state_changed_at: project.state_changed_at ?? null,
            played_ms: sumMs(pieces.filter((piece) => piece.work.project_id === project.id)),
            merged: mine.length,
            average_ms: average,
            first_try: mine.filter((task) => task.attempt === 1).length,
            building: works.some((work) => work.open && work.project_id === project.id),
        };
    });
}

function pauseEntry(pause, works) {
    return {
        kind: "pause",
        code: pause.code,
        started_at: iso(pause.start),
        ended_at: pause.closed ? iso(pause.end) : null,
        during: during(pause.start, works),
    };
}

// Merges count only from the start of the log: `from`, else the first span. Earlier merges were never timed.
function countedMerges(tasks, logStart, now) {
    return [...tasks].map(([id, task]) => ({ id, ...task }))
        .filter((task) => task.merged_at && logStart !== null && ms(task.merged_at) >= logStart && ms(task.merged_at) <= now);
}

// input: { now, from, spans (already scoped to the project), leases, leaseMinutes, lastSeenAt, tasks: Map,
//          projects, sessions, needsYou }. Pause spans are the whole harness: scope them before passing, never filter them here.
// needsYou is the count of cards that need you now, read from the cards themselves.
export function buildRunLog(input) {
    const {
        now: nowIso, from = null, spans, leases, leaseMinutes, lastSeenAt = null, tasks, projects, sessions, allPauses, needsYou,
    } = input;
    const now = ms(nowIso);
    const fromMs = from === null ? null : ms(from);
    const pauses = pauseIntervals(allPauses ?? spans, lastSeenAt === null ? null : ms(lastSeenAt), now)
        .map((pause) => clip(pause, fromMs)).filter(Boolean);
    const works = workIntervals(spans, leases, now, leaseMinutes, tasks).map((work) => clip(work, fromMs)).filter(Boolean);
    const pieces = playedPieces(works, pauses);
    const logStart = spans.length === 0 ? null : (fromMs ?? Math.min(...spans.map((span) => ms(span.started_at))));
    const merged = countedMerges(tasks, logStart, now);
    const stretches = stretchesOf(pieces, pauses).map((group) => stretchEntry(group, works, tasks));
    const timeline = [
        ...stretches.map((stretch) => ({ start: stretch.entry.started_at, entry: stretch.entry })),
        ...pauses.map((pause) => ({ start: iso(pause.start), entry: pauseEntry(pause, works) })),
    ].sort((a, b) => a.start.localeCompare(b.start)).map(({ entry }) => entry);
    const longest = stretches.reduce((best, stretch) => (!best || stretch.played > best.played ? stretch : best), null);
    return {
        now: nowIso,
        from,
        started_at: works.length ? iso(Math.min(...works.map((work) => work.start))) : null,
        totals: {
            played_ms: sumMs(pieces),
            unplugged_ms: sumMs(pauses),
            stops: pauses.filter((pause) => pause.closed).length,
            longest: longest ? { ms: longest.played, started_at: longest.entry.started_at, ended_at: longest.entry.ended_at } : null,
            merged: merged.length,
            needs_you: needsYou ?? [...tasks.values()].filter((task) => task.run_status === "needs_you").length,
        },
        timeline,
        projects: projectRows(projects, pieces, merged, works),
        tasks: taskRows(works, pieces, pauses, tasks, now),
        sessions,
    };
}
