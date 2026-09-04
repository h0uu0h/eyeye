"""Camera-derived behavior stats tool; only aggregates leave local storage."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from typing import Any

from app import config
from app.storage import repository


def query_behavior_stats(user_id: int, start_date: str, end_date: str) -> dict[str, Any]:
    if user_id != 1:
        raise ValueError("Phase 1 only permits user_id=1")
    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)

    minutes = repository.query_events(
        user_id, start, end, source=config.CAMERA_SOURCE, event_type="camera_minute"
    )
    breaks = repository.query_events(
        user_id, start, end, source=config.CAMERA_SOURCE, event_type="screen_break"
    )
    if not minutes and not breaks:
        return {
            "found": False,
            "period": {"start_date": start_date, "end_date": end_date},
            "message": "该日期范围没有摄像头行为数据（需要运行 scripts/track_camera.py 采集）",
        }

    per_day: dict[str, dict[str, Any]] = defaultdict(
        lambda: {
            "monitored_min": 0,
            "present_min": 0.0,
            "blink_count": 0,
            "distances": [],
            "min_distance_cm": None,
            "break_count": 0,
            "break_total_min": 0.0,
        }
    )
    for row in minutes:
        day = per_day[row["started_at"][:10]]
        meta = row["meta"]
        day["monitored_min"] += 1
        day["present_min"] += meta.get("presence_ratio", 0.0)
        day["blink_count"] += meta.get("blink_count", 0)
        if "avg_distance_cm" in meta:
            day["distances"].append(meta["avg_distance_cm"])
        if "min_distance_cm" in meta:
            current = day["min_distance_cm"]
            day["min_distance_cm"] = (
                meta["min_distance_cm"]
                if current is None
                else min(current, meta["min_distance_cm"])
            )
    for row in breaks:
        day = per_day[row["started_at"][:10]]
        seconds = (
            datetime.fromisoformat(row["ended_at"]) - datetime.fromisoformat(row["started_at"])
        ).total_seconds()
        day["break_count"] += 1
        day["break_total_min"] += seconds / 60

    daily = []
    for day_key in sorted(per_day):
        day = per_day[day_key]
        present_min = day["present_min"]
        distances = day.pop("distances")
        daily.append(
            {
                "date": day_key,
                "monitored_min": day["monitored_min"],
                "present_min": round(present_min, 1),
                "blinks_per_min": (
                    round(day["blink_count"] / present_min, 1) if present_min >= 1 else None
                ),
                "avg_distance_cm": (
                    round(sum(distances) / len(distances), 1) if distances else None
                ),
                "min_distance_cm": day["min_distance_cm"],
                "break_count": day["break_count"],
                "break_total_min": round(day["break_total_min"], 1),
            }
        )

    total_present = sum(item["present_min"] for item in daily)
    total_blinks = sum(day["blink_count"] for day in per_day.values())
    all_distances = [item["avg_distance_cm"] for item in daily if item["avg_distance_cm"]]
    return {
        "found": True,
        "period": {"start_date": start_date, "end_date": end_date},
        "note": "视距为基于虹膜直径的估算值；正常眨眼频率约 12-20 次/分钟，屏幕阅读时常降至一半以下",
        "days_with_data": len(daily),
        "monitored_min": sum(item["monitored_min"] for item in daily),
        "present_min": round(total_present, 1),
        "blinks_per_min": round(total_blinks / total_present, 1) if total_present >= 1 else None,
        "avg_distance_cm": (
            round(sum(all_distances) / len(all_distances), 1) if all_distances else None
        ),
        "min_distance_cm": min(
            (item["min_distance_cm"] for item in daily if item["min_distance_cm"] is not None),
            default=None,
        ),
        "break_count": sum(item["break_count"] for item in daily),
        "break_total_min": round(sum(item["break_total_min"] for item in daily), 1),
        "daily": daily,
    }
