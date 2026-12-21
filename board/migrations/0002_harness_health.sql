CREATE TABLE harness_health (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    failures TEXT NOT NULL,
    checked_at TEXT NOT NULL
);
