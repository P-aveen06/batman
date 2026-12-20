CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    "column" TEXT NOT NULL DEFAULT 'todo' CHECK ("column" IN ('todo', 'build', 'validation', 'in_pr', 'on_hold')),
    position INTEGER NOT NULL CHECK (position >= 1),
    autopilot INTEGER NOT NULL DEFAULT 0 CHECK (autopilot IN (0, 1)),
    attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    retry_limit INTEGER NOT NULL DEFAULT 3 CHECK (retry_limit >= 0),
    run_status TEXT NOT NULL DEFAULT 'idle' CHECK (run_status IN ('idle', 'queued', 'running', 'paused', 'needs_you', 'done')),
    held_from TEXT CHECK (held_from IN ('todo', 'build', 'validation', 'in_pr')),
    hold_requested INTEGER NOT NULL DEFAULT 0 CHECK (hold_requested IN (0, 1)),
    acceptance_checks TEXT NOT NULL DEFAULT '[]',
    remarks TEXT,
    branch TEXT,
    pr_url TEXT,
    pr_number INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision TEXT NOT NULL
);

CREATE INDEX tasks_queue ON tasks ("column", position, id);

CREATE TABLE task_events (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    details TEXT,
    idempotency_key TEXT UNIQUE
);

CREATE INDEX task_events_timeline ON task_events (task_id, at DESC);

CREATE TABLE leases (
    task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id),
    holder TEXT NOT NULL,
    job TEXT NOT NULL CHECK (job IN ('build', 'validation', 'ship')),
    epoch_id TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL
);

CREATE TABLE run_counter (
    day TEXT PRIMARY KEY NOT NULL,
    count INTEGER NOT NULL CHECK (count >= 0)
);
