"""SQLite connection and schema initialization."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager

from app import config


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    audience TEXT NOT NULL CHECK(audience IN ('adult','child')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS eye_usage_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    source TEXT NOT NULL,
    event_type TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    app_name TEXT,
    meta JSON
);

CREATE INDEX IF NOT EXISTS idx_eye_usage_user_started
ON eye_usage_events(user_id, started_at);

CREATE TABLE IF NOT EXISTS daily_summary (
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    total_screen_min INTEGER NOT NULL,
    longest_session_min INTEGER NOT NULL,
    session_count INTEGER NOT NULL,
    top_apps JSON,
    PRIMARY KEY (user_id, date)
);
"""


@contextmanager
def connection() -> Iterator[sqlite3.Connection]:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    database = sqlite3.connect(config.DATABASE_PATH)
    database.row_factory = sqlite3.Row
    database.execute("PRAGMA foreign_keys = ON")
    try:
        yield database
    finally:
        database.close()


def initialize() -> None:
    with connection() as database:
        database.executescript(SCHEMA)
        database.commit()
