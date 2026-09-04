"""主闭环业务对象的存取：病历、感受、候选事件、关注事项、提示、资料包、计划。

与 repository.py 的分工：那边负责会话与行为事件的采集面，这边负责
「家长理解 → 医疗决策 → 回流家庭」闭环里的业务对象。
"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from app.storage import db


def _now() -> str:
    return datetime.now().astimezone().isoformat()


def _row(row: Any) -> dict[str, Any]:
    return dict(row)


# ---------------------------------------------------------------- 病历/检查资料


def add_medical_record(
    user_id: int,
    record_date: str,
    record_type: str,
    source: str,
    data: dict[str, Any],
) -> int:
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT INTO medical_records (user_id, record_date, record_type, source, data, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user_id, record_date, record_type, source, json.dumps(data, ensure_ascii=False), _now()),
        )
        database.commit()
        return int(cursor.lastrowid)


def list_medical_records(user_id: int) -> list[dict[str, Any]]:
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT id, record_date, record_type, source, data, created_at
            FROM medical_records WHERE user_id = ? ORDER BY record_date DESC
            """,
            (user_id,),
        ).fetchall()
    records = []
    for row in rows:
        item = _row(row)
        item["data"] = json.loads(item["data"])
        records.append(item)
    return records


# ---------------------------------------------------------------- 感受日志


def add_feeling(user_id: int, feeling: str, source: str, felt_at: str | None = None) -> int:
    with db.connection() as database:
        cursor = database.execute(
            "INSERT INTO feelings_log (user_id, felt_at, feeling, source) VALUES (?, ?, ?, ?)",
            (user_id, felt_at or _now(), feeling, source),
        )
        database.commit()
        return int(cursor.lastrowid)


def list_feelings(user_id: int, since: str | None = None) -> list[dict[str, Any]]:
    sql = "SELECT id, felt_at, feeling, source FROM feelings_log WHERE user_id = ?"
    params: list[Any] = [user_id]
    if since:
        sql += " AND felt_at >= ?"
        params.append(since)
    sql += " ORDER BY felt_at DESC"
    with db.connection() as database:
        rows = database.execute(sql, params).fetchall()
    return [_row(row) for row in rows]


# ---------------------------------------------------------------- 候选事件


def add_candidate_event(
    user_id: int,
    kind: str,
    window_start: str,
    window_end: str,
    observed_days: int,
    covered_min: int,
    summary: str,
    status: str = "pending",
) -> int | None:
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT OR IGNORE INTO candidate_events
                (user_id, kind, window_start, window_end, observed_days, covered_min,
                 summary, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (user_id, kind, window_start, window_end, observed_days, covered_min, summary, status, _now()),
        )
        database.commit()
        return int(cursor.lastrowid) if cursor.rowcount == 1 else None


def list_candidate_events(user_id: int, status: str | None = None) -> list[dict[str, Any]]:
    sql = """
        SELECT id, kind, window_start, window_end, observed_days, covered_min,
               summary, status, created_at
        FROM candidate_events WHERE user_id = ?
    """
    params: list[Any] = [user_id]
    if status:
        sql += " AND status = ?"
        params.append(status)
    sql += " ORDER BY created_at DESC"
    with db.connection() as database:
        rows = database.execute(sql, params).fetchall()
    return [_row(row) for row in rows]


def set_candidate_event_status(user_id: int, event_id: int, status: str) -> dict[str, Any] | None:
    with db.connection() as database:
        cursor = database.execute(
            "UPDATE candidate_events SET status = ? WHERE id = ? AND user_id = ?",
            (status, event_id, user_id),
        )
        database.commit()
        if cursor.rowcount == 0:
            return None
        row = database.execute(
            "SELECT * FROM candidate_events WHERE id = ?", (event_id,)
        ).fetchone()
    return _row(row)


# ---------------------------------------------------------------- 关注事项


def create_concern(
    user_id: int,
    title: str,
    description: str | None,
    origin: str,
) -> dict[str, Any]:
    now = _now()
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT INTO concerns (user_id, title, description, origin, status, created_at)
            VALUES (?, ?, ?, ?, 'observing', ?)
            """,
            (user_id, title, description, origin, now),
        )
        concern_id = int(cursor.lastrowid)
        database.execute(
            "INSERT INTO concern_timeline (concern_id, happened_at, kind, content) VALUES (?, ?, 'created', ?)",
            (concern_id, now, "家长确认创建关注事项" if origin == "parent" else "由系统观察线索创建，家长已确认"),
        )
        database.commit()
    return {"id": concern_id, "title": title, "status": "observing"}


def list_concerns(user_id: int) -> list[dict[str, Any]]:
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT id, title, description, origin, status, created_at
            FROM concerns WHERE user_id = ? ORDER BY created_at DESC
            """,
            (user_id,),
        ).fetchall()
    return [_row(row) for row in rows]


def get_concern(user_id: int, concern_id: int) -> dict[str, Any] | None:
    with db.connection() as database:
        row = database.execute(
            "SELECT * FROM concerns WHERE id = ? AND user_id = ?", (concern_id, user_id)
        ).fetchone()
        if row is None:
            return None
        timeline = database.execute(
            "SELECT happened_at, kind, content FROM concern_timeline WHERE concern_id = ? ORDER BY happened_at",
            (concern_id,),
        ).fetchall()
    concern = _row(row)
    concern["timeline"] = [_row(item) for item in timeline]
    return concern


def append_concern_timeline(concern_id: int, kind: str, content: str) -> None:
    with db.connection() as database:
        database.execute(
            "INSERT INTO concern_timeline (concern_id, happened_at, kind, content) VALUES (?, ?, ?, ?)",
            (concern_id, _now(), kind, content),
        )
        database.commit()


def set_concern_status(user_id: int, concern_id: int, status: str) -> None:
    with db.connection() as database:
        database.execute(
            "UPDATE concerns SET status = ? WHERE id = ? AND user_id = ?",
            (status, concern_id, user_id),
        )
        database.commit()


# ---------------------------------------------------------------- 专业检查提示


def create_check_prompt(
    user_id: int,
    rule_id: str,
    rule_version: str,
    triggered_at: str,
    facts: dict[str, Any],
    message: str,
) -> dict[str, Any]:
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT INTO check_prompts
                (user_id, rule_id, rule_version, triggered_at, facts, message, status)
            VALUES (?, ?, ?, ?, ?, ?, 'open')
            """,
            (user_id, rule_id, rule_version, triggered_at, json.dumps(facts, ensure_ascii=False), message),
        )
        database.commit()
        prompt_id = int(cursor.lastrowid)
    return {
        "id": prompt_id,
        "rule_id": rule_id,
        "rule_version": rule_version,
        "triggered_at": triggered_at,
        "facts": facts,
        "message": message,
        "status": "open",
    }


def list_check_prompts(user_id: int, status: str | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM check_prompts WHERE user_id = ?"
    params: list[Any] = [user_id]
    if status:
        sql += " AND status = ?"
        params.append(status)
    sql += " ORDER BY triggered_at DESC"
    with db.connection() as database:
        rows = database.execute(sql, params).fetchall()
    prompts = []
    for row in rows:
        item = _row(row)
        item["facts"] = json.loads(item["facts"])
        prompts.append(item)
    return prompts


def acknowledge_check_prompt(user_id: int, prompt_id: int) -> bool:
    with db.connection() as database:
        cursor = database.execute(
            "UPDATE check_prompts SET status = 'acknowledged' WHERE id = ? AND user_id = ?",
            (prompt_id, user_id),
        )
        database.commit()
    return cursor.rowcount > 0


# ---------------------------------------------------------------- 就诊资料包


def create_visit_package(
    user_id: int, concern_id: int | None, summary: dict[str, Any]
) -> dict[str, Any]:
    now = _now()
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT INTO visit_packages (user_id, concern_id, created_at, summary, status)
            VALUES (?, ?, ?, ?, 'ready')
            """,
            (user_id, concern_id, now, json.dumps(summary, ensure_ascii=False)),
        )
        database.commit()
        package_id = int(cursor.lastrowid)
    return {"id": package_id, "concern_id": concern_id, "created_at": now, "status": "ready"}


def list_visit_packages(user_id: int) -> list[dict[str, Any]]:
    with db.connection() as database:
        rows = database.execute(
            """
            SELECT p.id, p.concern_id, p.created_at, p.status, c.title AS concern_title
            FROM visit_packages p LEFT JOIN concerns c ON c.id = p.concern_id
            WHERE p.user_id = ? ORDER BY p.created_at DESC
            """,
            (user_id,),
        ).fetchall()
    return [_row(row) for row in rows]


def get_visit_package(user_id: int, package_id: int) -> dict[str, Any] | None:
    with db.connection() as database:
        row = database.execute(
            """
            SELECT p.*, c.title AS concern_title
            FROM visit_packages p LEFT JOIN concerns c ON c.id = p.concern_id
            WHERE p.id = ? AND p.user_id = ?
            """,
            (package_id, user_id),
        ).fetchone()
    if row is None:
        return None
    package = _row(row)
    package["summary"] = json.loads(package["summary"])
    return package


def set_visit_package_status(user_id: int, package_id: int, status: str) -> None:
    with db.connection() as database:
        database.execute(
            "UPDATE visit_packages SET status = ? WHERE id = ? AND user_id = ?",
            (status, package_id, user_id),
        )
        database.commit()


# ---------------------------------------------------------------- 管理计划


def create_doctor_plan(
    user_id: int,
    package_id: int | None,
    stage: str,
    doctor_record: str,
    parent_actions: list[dict[str, Any]],
    child_actions: list[dict[str, Any]],
    review_at: str | None,
) -> dict[str, Any]:
    now = _now()
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT INTO doctor_plans
                (user_id, package_id, created_at, stage, doctor_record,
                 parent_actions, child_actions, review_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                package_id,
                now,
                stage,
                doctor_record,
                json.dumps(parent_actions, ensure_ascii=False),
                json.dumps(child_actions, ensure_ascii=False),
                review_at,
            ),
        )
        database.commit()
        plan_id = int(cursor.lastrowid)
    return {"id": plan_id, "created_at": now, "stage": stage}


def latest_doctor_plan(user_id: int) -> dict[str, Any] | None:
    with db.connection() as database:
        row = database.execute(
            "SELECT * FROM doctor_plans WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
            (user_id,),
        ).fetchone()
    if row is None:
        return None
    plan = _row(row)
    plan["parent_actions"] = json.loads(plan["parent_actions"])
    plan["child_actions"] = json.loads(plan["child_actions"])
    return plan


def current_stage(user_id: int) -> str:
    """阶段只能由医生提交计划时确认；没有计划时默认常规预防。"""
    plan = latest_doctor_plan(user_id)
    return plan["stage"] if plan else "prevention"


# ---------------------------------------------------------------- 家庭行动计划


def create_family_plan_item(user_id: int, title: str, cadence: str) -> dict[str, Any]:
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT INTO family_plan_items (user_id, title, cadence, active, created_at)
            VALUES (?, ?, ?, 1, ?)
            """,
            (user_id, title, cadence, _now()),
        )
        database.commit()
        item_id = int(cursor.lastrowid)
    return {"id": item_id, "title": title, "cadence": cadence, "active": 1}


def list_family_plan_items(user_id: int, active_only: bool = True) -> list[dict[str, Any]]:
    sql = "SELECT id, title, cadence, active, created_at FROM family_plan_items WHERE user_id = ?"
    params: list[Any] = [user_id]
    if active_only:
        sql += " AND active = 1"
    sql += " ORDER BY created_at"
    with db.connection() as database:
        rows = database.execute(sql, params).fetchall()
    return [_row(row) for row in rows]


def archive_family_plan_item(user_id: int, item_id: int) -> bool:
    with db.connection() as database:
        cursor = database.execute(
            "UPDATE family_plan_items SET active = 0 WHERE id = ? AND user_id = ?",
            (item_id, user_id),
        )
        database.commit()
    return cursor.rowcount > 0


# ---------------------------------------------------------------- 行动记录


def log_action(
    user_id: int,
    plan_id: int | None,
    family_plan_item_id: int | None,
    action_id: str,
    origin: str,
    action_text: str,
    autonomy: str,
    completion_date: str,
) -> dict[str, Any]:
    completed_at = _now()
    with db.connection() as database:
        cursor = database.execute(
            """
            INSERT OR IGNORE INTO action_log
                (user_id, plan_id, family_plan_item_id, action_id, origin,
                 action_text, completed_at, completion_date, autonomy)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                plan_id,
                family_plan_item_id,
                action_id,
                origin,
                action_text,
                completed_at,
                completion_date,
                autonomy,
            ),
        )
        database.commit()
        if cursor.rowcount == 1:
            return {"id": int(cursor.lastrowid), "created": True}
        row = database.execute(
            """
            SELECT id FROM action_log
            WHERE user_id = ? AND action_id = ? AND completion_date = ?
            """,
            (user_id, action_id, completion_date),
        ).fetchone()
    return {"id": int(row["id"]) if row else None, "created": False}


def list_actions(user_id: int, since: str | None = None) -> list[dict[str, Any]]:
    sql = """
        SELECT id, plan_id, family_plan_item_id, action_id, origin,
               action_text, completed_at, completion_date, autonomy
        FROM action_log WHERE user_id = ?
    """
    params: list[Any] = [user_id]
    if since:
        sql += " AND completed_at >= ?"
        params.append(since)
    sql += " ORDER BY completed_at DESC"
    with db.connection() as database:
        rows = database.execute(sql, params).fetchall()
    return [_row(row) for row in rows]


def autonomy_breakdown(user_id: int, since: str | None = None) -> dict[str, int]:
    counts = {"self": 0, "prompted": 0, "invited": 0, "negotiated": 0}
    for row in list_actions(user_id, since):
        counts[row["autonomy"]] = counts.get(row["autonomy"], 0) + 1
    return counts
