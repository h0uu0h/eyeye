"""Aggregated eye-usage query tool; no raw events leave local storage."""

from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import Any

from app.core.registry import tool
from app.storage import repository


@tool(
    name="query_usage_data",
    description="查询当前用户在指定日期区间的聚合用眼数据；涉及用眼数字时必须调用",
    parameters={
        "type": "object",
        "properties": {
            "user_id": {"type": "integer", "description": "当前用户 ID，固定为 1"},
            "start_date": {"type": "string", "format": "date", "description": "开始日期 YYYY-MM-DD"},
            "end_date": {"type": "string", "format": "date", "description": "结束日期 YYYY-MM-DD"},
        },
        "required": ["user_id", "start_date", "end_date"],
        "additionalProperties": False,
    },
)
def query_usage_data(user_id: int, start_date: str, end_date: str) -> dict[str, Any]:
    if user_id != 1:
        raise ValueError("Phase 1 only permits user_id=1")
    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)
    rows = repository.query_daily_summaries(user_id, start, end)
    if not rows:
        return {
            "found": False,
            "period": {"start_date": start_date, "end_date": end_date},
            "message": "该日期范围没有聚合用眼数据",
        }

    total = sum(row["total_screen_min"] for row in rows)
    app_minutes: dict[str, int] = defaultdict(int)
    for row in rows:
        for app, minutes in row["top_apps"].items():
            app_minutes[app] += minutes
    maximum_day = max(rows, key=lambda row: row["total_screen_min"])
    return {
        "found": True,
        "period": {"start_date": start_date, "end_date": end_date},
        "days_with_data": len(rows),
        "total_screen_min": total,
        "average_daily_screen_min": round(total / len(rows), 1),
        "longest_session_min": max(row["longest_session_min"] for row in rows),
        "session_count": sum(row["session_count"] for row in rows),
        "highest_usage_day": {
            "date": maximum_day["date"],
            "total_screen_min": maximum_day["total_screen_min"],
        },
        "top_apps": dict(
            sorted(app_minutes.items(), key=lambda item: item[1], reverse=True)[:5]
        ),
        "daily": rows,
    }
