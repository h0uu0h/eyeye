"""Camera-derived behavior stats tool; only aggregates leave local storage."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from typing import Any

from app import config
from app.core.coverage import CAMERA_METRICS, PRESENCE_THRESHOLD, coverage_summary
from app.storage import repository
from app.child_scope import validate_tool_child


def _metrics(minutes: list[dict], breaks: list[dict]) -> dict[str, Any]:
    """Input minutes have already passed presence and daily coverage checks."""
    blinks = [row["meta"]["blink_count"] for row in minutes if row["meta"].get("blink_count") is not None]
    distances = [row["meta"]["avg_distance_cm"] for row in minutes if row["meta"].get("avg_distance_cm") is not None]
    minimums = [row["meta"]["min_distance_cm"] for row in minutes if row["meta"].get("min_distance_cm") is not None]
    return {
        "blinks_per_min": round(sum(blinks) / len(blinks), 1) if blinks else None,
        "avg_distance_cm": round(sum(distances) / len(distances), 1) if distances else None,
        "min_distance_cm": min(minimums, default=None),
        "break_count": len(breaks),
        "break_total_min": round(sum(
            (datetime.fromisoformat(row["ended_at"]) - datetime.fromisoformat(row["started_at"])).total_seconds() / 60
            for row in breaks
        ), 1),
    }


def query_behavior_stats(user_id: int, start_date: str, end_date: str) -> dict[str, Any]:
    validate_tool_child(user_id)
    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)

    minutes = repository.query_events(
        user_id, start, end, source=config.CAMERA_SOURCE, event_type="camera_minute"
    )
    breaks = repository.query_events(
        user_id, start, end, source=config.CAMERA_SOURCE, event_type="screen_break"
    )
    cov = coverage_summary(user_id, start, end)
    per_day: dict[str, list[dict]] = defaultdict(list)
    breaks_per_day: dict[str, list[dict]] = defaultdict(list)
    for row in minutes:
        per_day[row["started_at"][:10]].append(row)
    for row in breaks:
        breaks_per_day[row["started_at"][:10]].append(row)

    daily = []
    eligible_minutes, eligible_breaks = [], []
    missing = {key: None for key in CAMERA_METRICS}
    for day_key in sorted(set(cov["daily"]) | set(breaks_per_day)):
        rows = per_day.get(day_key, [])
        day_breaks = breaks_per_day.get(day_key, [])
        day_cov = cov["daily"].get(day_key, {"covered_min": 0, "coverage_rate": 0, "low_coverage": True})
        valid = [row for row in rows if float(row["meta"].get("presence_ratio", 0)) >= PRESENCE_THRESHOLD]
        sufficient = cov["sufficient"] and not day_cov["low_coverage"] and bool(valid)
        if sufficient:
            eligible_minutes.extend(valid)
            eligible_breaks.extend(day_breaks)
        daily.append({
            "date": day_key,
            "monitored_min": len(rows),
            "present_min": round(sum(row["meta"].get("presence_ratio", 0) for row in rows), 1),
            "covered_min": day_cov["covered_min"],
            "coverage_rate": day_cov["coverage_rate"],
            "sufficient": sufficient,
            **(_metrics(valid, day_breaks) if sufficient else missing),
        })

    found = bool(minutes or breaks)
    return {
        "found": found,
        "sufficient": cov["sufficient"],
        "coverage": cov,
        "message": cov["message"] if found else "该日期范围没有摄像头行为记录，暂不生成统计。",
        "period": {"start_date": start_date, "end_date": end_date},
        "note": "眨眼频率按有效观察分钟计算；低覆盖日期不参与统计，视距为估算值。",
        "days_with_data": len(set(per_day) | set(breaks_per_day)),
        "monitored_min": len(minutes),
        "present_min": round(sum(row["meta"].get("presence_ratio", 0) for row in minutes), 1),
        **(_metrics(eligible_minutes, eligible_breaks) if cov["sufficient"] else missing),
        "daily": daily,
    }
