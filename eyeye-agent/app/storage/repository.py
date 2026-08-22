"""The only application-level API for reading and writing persisted data."""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime
from typing import Any

from app.datasources.base import EyeUsageEvent
from app.storage import db


def initialize_database() -> None:
    db.initialize()


def upsert_user(user_id: int, name: str, audience: str) -> None:
    if audience not in {"adult", "child"}:
        raise ValueError("audience must be 'adult' or 'child'")
    with db.connection() as database:
        database.execute(
            """
            INSERT INTO users (id, name, audience, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name, audience=excluded.audience
            """,
            (user_id, name, audience, datetime.now().astimezone().isoformat()),
        )
        database.commit()


def replace_events(
    user_id: int,
    source: str,
    start_date: date,
    end_date: date,
    events: Iterable[EyeUsageEvent],
) -> int:
    normalized = list(events)
    if any(event.source != source for event in normalized):
        raise ValueError("all events must match the selected source")

    with db.connection() as database:
        database.execute(
            """
            DELETE FROM eye_usage_events
            WHERE user_id = ? AND source = ? AND date(started_at) BETWEEN ? AND ?
            """,
            (user_id, source, start_date.isoformat(), end_date.isoformat()),
        )
        database.executemany(
            """
            INSERT INTO eye_usage_events
                (user_id, source, event_type, started_at, ended_at, app_name, meta)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    user_id,
                    event.source,
                    event.event_type,
                    event.started_at.isoformat(),
                    event.ended_at.isoformat(),
                    event.app_name,
                    json.dumps(event.meta, ensure_ascii=False),
                )
                for event in normalized
            ],
        )
        database.commit()
    return len(normalized)


def rebuild_daily_summaries(user_id: int, start_date: date, end_date: date) -> int:
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT started_at, ended_at, app_name
            FROM eye_usage_events
            WHERE user_id = ? AND event_type = 'screen_session'
              AND date(started_at) BETWEEN ? AND ?
            ORDER BY started_at
            """,
            (user_id, start_date.isoformat(), end_date.isoformat()),
        ).fetchall()

        grouped: dict[str, list[Any]] = defaultdict(list)
        for row in rows:
            grouped[datetime.fromisoformat(row["started_at"]).date().isoformat()].append(row)

        database.execute(
            "DELETE FROM daily_summary WHERE user_id = ? AND date BETWEEN ? AND ?",
            (user_id, start_date.isoformat(), end_date.isoformat()),
        )
        summaries: list[tuple[Any, ...]] = []
        for day, day_rows in grouped.items():
            durations = [
                round(
                    (
                        datetime.fromisoformat(row["ended_at"])
                        - datetime.fromisoformat(row["started_at"])
                    ).total_seconds()
                    / 60
                )
                for row in day_rows
            ]
            app_minutes: dict[str, int] = defaultdict(int)
            for row, duration in zip(day_rows, durations, strict=True):
                app_minutes[row["app_name"] or "未知应用"] += duration
            top_apps = dict(
                sorted(app_minutes.items(), key=lambda item: item[1], reverse=True)[:5]
            )
            summaries.append(
                (
                    user_id,
                    day,
                    sum(durations),
                    max(durations),
                    len(durations),
                    json.dumps(top_apps, ensure_ascii=False),
                )
            )

        database.executemany(
            """
            INSERT INTO daily_summary
                (user_id, date, total_screen_min, longest_session_min, session_count, top_apps)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            summaries,
        )
        database.commit()
    return len(summaries)


def query_daily_summaries(
    user_id: int, start_date: date, end_date: date
) -> list[dict[str, Any]]:
    if end_date < start_date:
        raise ValueError("end_date must not be earlier than start_date")
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT date, total_screen_min, longest_session_min, session_count, top_apps
            FROM daily_summary
            WHERE user_id = ? AND date BETWEEN ? AND ?
            ORDER BY date
            """,
            (user_id, start_date.isoformat(), end_date.isoformat()),
        ).fetchall()
    return [
        {
            "date": row["date"],
            "total_screen_min": row["total_screen_min"],
            "longest_session_min": row["longest_session_min"],
            "session_count": row["session_count"],
            "top_apps": json.loads(row["top_apps"] or "{}"),
        }
        for row in rows
    ]


def query_events(
    user_id: int,
    start_date: date,
    end_date: date,
    source: str | None = None,
    event_type: str | None = None,
) -> list[dict[str, Any]]:
    if end_date < start_date:
        raise ValueError("end_date must not be earlier than start_date")
    sql = """
        SELECT source, event_type, started_at, ended_at, app_name, meta
        FROM eye_usage_events
        WHERE user_id = ? AND date(started_at) BETWEEN ? AND ?
    """
    params: list[Any] = [user_id, start_date.isoformat(), end_date.isoformat()]
    if source is not None:
        sql += " AND source = ?"
        params.append(source)
    if event_type is not None:
        sql += " AND event_type = ?"
        params.append(event_type)
    sql += " ORDER BY started_at"
    with db.connection() as database:
        rows = database.execute(sql, params).fetchall()
    return [
        {
            "source": row["source"],
            "event_type": row["event_type"],
            "started_at": row["started_at"],
            "ended_at": row["ended_at"],
            "app_name": row["app_name"],
            "meta": json.loads(row["meta"] or "{}"),
        }
        for row in rows
    ]


def count_events(user_id: int, source: str, day: date) -> int:
    with db.connection() as database:
        row = database.execute(
            """
            SELECT COUNT(*) AS n FROM eye_usage_events
            WHERE user_id = ? AND source = ? AND date(started_at) = ?
            """,
            (user_id, source, day.isoformat()),
        ).fetchone()
    return int(row["n"])


def get_user(user_id: int) -> dict[str, Any] | None:
    with db.connection() as database:
        row = database.execute(
            "SELECT id, name, audience, created_at FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    return dict(row) if row else None
