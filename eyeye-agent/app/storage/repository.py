"""The only application-level API for reading and writing persisted data."""

from __future__ import annotations

import json
import uuid
from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime
from typing import Any

from app.datasources.base import EyeUsageEvent
from app.storage import db


def initialize_database() -> None:
    db.initialize()


def _now() -> str:
    return datetime.now().astimezone().isoformat()


def _conversation_title(text: str) -> str:
    title = " ".join(text.strip().split())
    if not title:
        return "新对话"
    return f"{title[:28]}…" if len(title) > 28 else title


def _validate_audience(audience: str) -> str:
    if audience not in {"doctor", "parent", "child"}:
        raise ValueError("audience must be 'doctor', 'parent', or 'child'")
    return audience


def create_conversation(
    *, user_id: int, audience: str, first_message: str | None = None
) -> dict[str, Any]:
    if user_id != 1:
        raise ValueError("Only user_id=1 is supported")
    audience = _validate_audience(audience)
    conversation_id = f"chat-{uuid.uuid4().hex}"
    now = _now()
    title = _conversation_title(first_message or "")
    with db.connection() as database:
        database.execute(
            """
            INSERT INTO conversations
                (id, user_id, audience, title, runtime_session_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, NULL, ?, ?)
            """,
            (conversation_id, user_id, audience, title, now, now),
        )
        database.commit()
    return {
        "id": conversation_id,
        "audience": audience,
        "title": title,
        "created_at": now,
        "updated_at": now,
        "message_count": 0,
    }


def list_conversations(*, user_id: int) -> list[dict[str, Any]]:
    if user_id != 1:
        raise ValueError("Only user_id=1 is supported")
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT c.id, c.audience, c.title, c.created_at, c.updated_at,
                   COUNT(m.id) AS message_count
            FROM conversations AS c
            LEFT JOIN conversation_messages AS m ON m.conversation_id = c.id
            WHERE c.user_id = ?
            GROUP BY c.id
            ORDER BY c.updated_at DESC
            """,
            (user_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def get_conversation(
    *, conversation_id: str, user_id: int
) -> dict[str, Any] | None:
    if user_id != 1:
        raise ValueError("Only user_id=1 is supported")
    with db.connection() as database:
        row = database.execute(
            """
            SELECT id, audience, title, runtime_session_id, created_at, updated_at
            FROM conversations
            WHERE id = ? AND user_id = ?
            """,
            (conversation_id, user_id),
        ).fetchone()
        if row is None:
            return None
        messages = database.execute(
            """
            SELECT id, role, content, steps, created_at
            FROM conversation_messages
            WHERE conversation_id = ?
            ORDER BY id
            """,
            (conversation_id,),
        ).fetchall()
    return {
        **dict(row),
        "messages": [
            {
                "id": message["id"],
                "role": message["role"],
                "content": message["content"],
                "steps": json.loads(message["steps"] or "[]"),
                "created_at": message["created_at"],
            }
            for message in messages
        ],
    }


def append_conversation_message(
    *,
    conversation_id: str,
    user_id: int,
    role: str,
    content: str,
    steps: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    if user_id != 1:
        raise ValueError("Only user_id=1 is supported")
    if role not in {"user", "assistant"}:
        raise ValueError("role must be 'user' or 'assistant'")
    now = _now()
    with db.connection() as database:
        conversation = database.execute(
            "SELECT title FROM conversations WHERE id = ? AND user_id = ?",
            (conversation_id, user_id),
        ).fetchone()
        if conversation is None:
            raise LookupError("Conversation not found")
        cursor = database.execute(
            """
            INSERT INTO conversation_messages
                (conversation_id, role, content, steps, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                conversation_id,
                role,
                content,
                json.dumps(steps or [], ensure_ascii=False),
                now,
            ),
        )
        if role == "user" and conversation["title"] == "新对话":
            database.execute(
                "UPDATE conversations SET title = ? WHERE id = ?",
                (_conversation_title(content), conversation_id),
            )
        database.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?",
            (now, conversation_id),
        )
        database.commit()
    return {
        "id": cursor.lastrowid,
        "role": role,
        "content": content,
        "steps": steps or [],
        "created_at": now,
    }


def set_conversation_runtime_session(
    *, conversation_id: str, user_id: int, runtime_session_id: str
) -> None:
    with db.connection() as database:
        cursor = database.execute(
            """
            UPDATE conversations
            SET runtime_session_id = ?
            WHERE id = ? AND user_id = ?
            """,
            (runtime_session_id, conversation_id, user_id),
        )
        if cursor.rowcount != 1:
            raise LookupError("Conversation not found")
        database.execute(
            """
            INSERT OR IGNORE INTO conversation_runtime_sessions
                (conversation_id, session_id, created_at)
            VALUES (?, ?, ?)
            """,
            (conversation_id, runtime_session_id, _now()),
        )
        database.commit()


def conversation_runtime_session_ids(
    *, conversation_id: str, user_id: int
) -> list[str]:
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT sessions.session_id
            FROM conversation_runtime_sessions AS sessions
            JOIN conversations AS conversations
              ON conversations.id = sessions.conversation_id
            WHERE sessions.conversation_id = ? AND conversations.user_id = ?
            """,
            (conversation_id, user_id),
        ).fetchall()
    return [str(row["session_id"]) for row in rows]


def rename_conversation(
    *, conversation_id: str, user_id: int, title: str
) -> dict[str, Any] | None:
    normalized = " ".join(title.strip().split())
    if not normalized:
        raise ValueError("title must not be empty")
    now = _now()
    with db.connection() as database:
        cursor = database.execute(
            """
            UPDATE conversations SET title = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (normalized[:80], now, conversation_id, user_id),
        )
        database.commit()
    if cursor.rowcount != 1:
        return None
    return {"id": conversation_id, "title": normalized[:80], "updated_at": now}


def delete_conversation(*, conversation_id: str, user_id: int) -> bool:
    with db.connection() as database:
        cursor = database.execute(
            "DELETE FROM conversations WHERE id = ? AND user_id = ?",
            (conversation_id, user_id),
        )
        database.commit()
    return cursor.rowcount == 1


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


def upsert_events(user_id: int, source: str, events: Iterable[EyeUsageEvent]) -> int:
    """Insert live source buckets without deleting data from earlier collector runs."""
    normalized = list(events)
    if any(event.source != source for event in normalized):
        raise ValueError("all events must match the selected source")
    if not normalized:
        return 0

    with db.connection() as database:
        database.executemany(
            """
            INSERT INTO eye_usage_events
                (user_id, source, event_type, started_at, ended_at, app_name, meta)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, source, event_type, started_at) DO UPDATE SET
                ended_at = excluded.ended_at,
                app_name = excluded.app_name,
                meta = excluded.meta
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


def latest_event_at(user_id: int, source: str, event_type: str) -> str | None:
    with db.connection() as database:
        row = database.execute(
            """
            SELECT ended_at
            FROM eye_usage_events
            WHERE user_id = ? AND source = ? AND event_type = ?
            ORDER BY ended_at DESC
            LIMIT 1
            """,
            (user_id, source, event_type),
        ).fetchone()
    return str(row["ended_at"]) if row else None


def get_user(user_id: int) -> dict[str, Any] | None:
    with db.connection() as database:
        row = database.execute(
            "SELECT id, name, audience, created_at FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    return dict(row) if row else None
