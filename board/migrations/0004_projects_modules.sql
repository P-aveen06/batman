CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    repo TEXT NOT NULL,
    base_branch TEXT NOT NULL DEFAULT 'main',
    integration_branch TEXT NOT NULL DEFAULT 'agent/integration',
    sonar_project_key TEXT,
    state TEXT NOT NULL DEFAULT 'paused' CHECK (state IN ('running', 'paused')),
    source TEXT NOT NULL DEFAULT 'demo',
    owner_id TEXT,
    position INTEGER NOT NULL CHECK (position >= 1),
    state_changed_at TEXT,
    last_started_at TEXT,
    integration_gate TEXT,
    main_gate TEXT,
    created_at TEXT NOT NULL
);

INSERT INTO projects (id, name, repo, sonar_project_key, state, position, state_changed_at, created_at)
VALUES ('todo-app', 'Todo app', 'P-aveen06/nightshift-todo-app', 'P-aveen06_nightshift-todo-app',
    'paused', 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE modules (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    acceptance_criteria TEXT NOT NULL DEFAULT '[]',
    depends_on TEXT NOT NULL DEFAULT '[]',
    autopilot INTEGER NOT NULL DEFAULT 1 CHECK (autopilot IN (0, 1)),
    position INTEGER NOT NULL CHECK (position >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, key)
);

CREATE INDEX modules_position ON modules (project_id, position);

ALTER TABLE tasks ADD COLUMN project_id TEXT NOT NULL DEFAULT 'todo-app';
ALTER TABLE tasks ADD COLUMN module_id TEXT;
ALTER TABLE tasks ADD COLUMN key TEXT;
ALTER TABLE tasks ADD COLUMN type TEXT CHECK (type IN ('feature', 'bug', 'chore'));
ALTER TABLE tasks ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN out_of_scope TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN module_position INTEGER;
ALTER TABLE tasks ADD COLUMN retry_notes TEXT;
ALTER TABLE tasks ADD COLUMN blocker TEXT;
ALTER TABLE tasks ADD COLUMN wait_code TEXT CHECK (wait_code IN ('usage_limit', 'network', 'service_down'));
ALTER TABLE tasks ADD COLUMN resume_at TEXT;
ALTER TABLE tasks ADD COLUMN last_gate TEXT CHECK (last_gate IN ('ok', 'failed'));
ALTER TABLE tasks ADD COLUMN stage_entered_at TEXT;
ALTER TABLE tasks ADD COLUMN merged_at TEXT;

-- Backfill from the event journal once; the Worker reads these columns afterwards.
UPDATE tasks
SET merged_at = (
    SELECT at FROM task_events
    WHERE task_id = tasks.id AND kind = 'pr_opened'
    ORDER BY at DESC, rowid DESC LIMIT 1
)
WHERE "column" = 'in_pr' AND run_status = 'done';

UPDATE tasks
SET last_gate = (
    SELECT CASE WHEN json_extract(details, '$.status') = 'OK' THEN 'ok' ELSE 'failed' END
    FROM task_events
    WHERE task_id = tasks.id AND kind = 'quality_gate'
    ORDER BY at DESC, rowid DESC LIMIT 1
);

CREATE INDEX tasks_project ON tasks (project_id, "column", position);
CREATE INDEX tasks_active ON tasks (project_id, "column") WHERE run_status IN ('queued', 'running');
CREATE INDEX tasks_unmerged ON tasks (module_id, module_position) WHERE merged_at IS NULL AND module_id IS NOT NULL;
CREATE UNIQUE INDEX tasks_key ON tasks (project_id, key) WHERE key IS NOT NULL;
CREATE INDEX tasks_loose_todo ON tasks (project_id, position) WHERE module_id IS NULL AND "column" = 'todo';
CREATE INDEX tasks_needs_you ON tasks (project_id) WHERE run_status = 'needs_you';
CREATE INDEX tasks_merged ON tasks (merged_at) WHERE merged_at IS NOT NULL;

CREATE TABLE run_spans (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('work', 'pause')),
    project_id TEXT,
    task_id TEXT,
    attempt INTEGER,
    stage TEXT,
    code TEXT,
    outcome TEXT,
    epoch_id TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT
);

CREATE UNIQUE INDEX run_spans_one_open_pause ON run_spans (kind) WHERE kind = 'pause' AND ended_at IS NULL;
CREATE INDEX run_spans_started ON run_spans (started_at);
CREATE INDEX run_spans_task ON run_spans (task_id, started_at);
CREATE INDEX run_spans_open ON run_spans (kind, task_id) WHERE ended_at IS NULL;
CREATE INDEX run_spans_epoch ON run_spans (epoch_id);

CREATE TABLE harness_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'waiting')),
    code TEXT,
    resume_at TEXT,
    detail TEXT,
    last_seen_at TEXT
);

INSERT INTO harness_status (id) VALUES (1);

CREATE TABLE tirion_sessions (
    session_id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    project_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('write', 'fix')),
    model TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    result TEXT CHECK (result IN ('completed', 'interrupted', 'failed', 'timed_out')),
    tokens TEXT,
    estimated_usd REAL,
    actions TEXT,
    files_changed INTEGER,
    summary TEXT
);

CREATE INDEX tirion_sessions_task ON tirion_sessions (task_id, started_at);
CREATE INDEX tirion_sessions_started ON tirion_sessions (started_at);
