"""有效观察覆盖：全平台一切比率的唯一分母。

口径（沿用 PRD 定义）：一分钟计入有效观察，当且仅当
  1. 摄像头行为采集在该分钟产出了 camera_minute 事件；
  2. 该分钟的人脸在场率（presence）达到阈值。

首页、趋势、医生摘要引用任何比率时，都必须带上这里算出的
covered_min / coverage_rate；覆盖不足时调用方应显示"数据不足"而非数字。
"""

from __future__ import annotations

from datetime import date
from typing import Any

from app import config
from app.storage import repository

PRESENCE_THRESHOLD = 0.5
# 低于该覆盖率的自然日不应参与趋势对比（阈值为工程默认，待真实数据校准）
LOW_COVERAGE_RATE = 0.2


def daily_coverage(user_id: int, start: date, end: date) -> dict[str, dict[str, Any]]:
    """Return {date: {covered_min, screen_min, coverage_rate, low_coverage}}."""
    minutes = repository.query_events(
        user_id, start, end, source=config.CAMERA_SOURCE, event_type="camera_minute"
    )
    covered: dict[str, int] = {}
    for row in minutes:
        meta = row["meta"]
        if float(meta.get("presence_ratio", 0.0)) >= PRESENCE_THRESHOLD:
            day = row["started_at"][:10]
            covered[day] = covered.get(day, 0) + 1

    summaries = repository.query_daily_summaries(user_id, start, end)
    screen: dict[str, int] = {
        row["date"]: int(row["total_screen_min"]) for row in summaries
    }

    result: dict[str, dict[str, Any]] = {}
    for day in sorted(set(covered) | set(screen)):
        covered_min = covered.get(day, 0)
        screen_min = screen.get(day, 0)
        rate = round(covered_min / screen_min, 3) if screen_min > 0 else 0.0
        result[day] = {
            "covered_min": covered_min,
            "screen_min": screen_min,
            "coverage_rate": min(rate, 1.0),
            "low_coverage": rate < LOW_COVERAGE_RATE,
        }
    return result


def coverage_summary(user_id: int, start: date, end: date) -> dict[str, Any]:
    """Aggregate coverage for a period, for首页与医生摘要."""
    daily = daily_coverage(user_id, start, end)
    covered_days = [d for d, v in daily.items() if v["covered_min"] > 0]
    total_covered = sum(v["covered_min"] for v in daily.values())
    total_screen = sum(v["screen_min"] for v in daily.values())
    return {
        "period": {"start_date": start.isoformat(), "end_date": end.isoformat()},
        "covered_days": len(covered_days),
        "total_days_with_screen": len([v for v in daily.values() if v["screen_min"] > 0]),
        "covered_min": total_covered,
        "screen_min": total_screen,
        "coverage_rate": round(total_covered / total_screen, 3) if total_screen else 0.0,
        "sufficient": total_covered >= 60 and len(covered_days) >= 3,
        "daily": daily,
    }
