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
MIN_COVERED_MIN = 60
MIN_COVERED_DAYS = 3
BEHAVIOR_POLICY_VERSION = 1
INSUFFICIENT_MESSAGE = "有效观察不足，暂不生成摄像头行为统计或趋势。"
CAMERA_METRICS = ("blinks_per_min", "avg_distance_cm", "min_distance_cm", "break_count", "break_total_min")


def sufficient_coverage(coverage: dict[str, Any]) -> bool:
    """One quality gate for aggregate camera statistics and saved snapshots."""
    return (
        coverage.get("eligible_min", 0) >= MIN_COVERED_MIN
        and coverage.get("eligible_days", 0) >= coverage.get("required_days", MIN_COVERED_DAYS)
        and coverage.get("coverage_rate", 0) >= LOW_COVERAGE_RATE
    )


def quality_message(coverage: dict[str, Any]) -> str:
    if sufficient_coverage(coverage):
        return "摄像头统计仅来自覆盖充分的有效观察记录。"
    return (f"{INSUFFICIENT_MESSAGE}需至少 {coverage.get('required_days', MIN_COVERED_DAYS)} 个覆盖充分的观察日、"
            f"累计 {MIN_COVERED_MIN} 分钟有效观察，且覆盖率达到 {LOW_COVERAGE_RATE:.0%}。")


def guard_behavior_snapshot(summary: dict[str, Any]) -> dict[str, Any]:
    """Guard a response copy using saved evidence; never rewrite a sent snapshot."""
    cov = dict(summary.get("coverage") or {})
    consultation = summary.get("consultation")
    shared = not consultation or "behavior" in consultation.get("shared_sections", [])
    if not shared:
        status, message = "not_shared", "家长未共享行为摘要。"
    elif cov.get("policy_version") != BEHAVIOR_POLICY_VERSION:
        status, message = "unverified", "这份历史资料包尚未校验统计质量，暂不展示摄像头统计；可重新生成资料包。"
    elif not sufficient_coverage(cov):
        status, message = "insufficient", quality_message(cov)
    else:
        status, message = "sufficient", "摄像头统计仅来自覆盖充分的有效观察记录。"
    cov.update(sufficient=status == "sufficient", status=status, message=message)
    behavior = dict(summary.get("behavior") or {})
    if not cov["sufficient"]:
        behavior.update({key: None for key in CAMERA_METRICS})
    return {**summary, "coverage": cov, "behavior": behavior}


def daily_coverage(user_id: int, start: date, end: date) -> dict[str, dict[str, Any]]:
    """Return {date: {covered_min, screen_min, coverage_rate, low_coverage}}."""
    minutes = repository.query_events(
        user_id, start, end, source=config.CAMERA_SOURCE, event_type="camera_minute"
    )
    covered: dict[str, int] = {}
    monitored: dict[str, int] = {}
    for row in minutes:
        day = row["started_at"][:10]
        monitored[day] = monitored.get(day, 0) + 1
        meta = row["meta"]
        if float(meta.get("presence_ratio", 0.0)) >= PRESENCE_THRESHOLD:
            covered[day] = covered.get(day, 0) + 1

    summaries = repository.query_daily_summaries(user_id, start, end)
    screen: dict[str, int] = {
        row["date"]: int(row["total_screen_min"]) for row in summaries
    }

    result: dict[str, dict[str, Any]] = {}
    for day in sorted(set(monitored) | set(screen)):
        covered_min = covered.get(day, 0)
        screen_min = screen.get(day, 0)
        rate = round(covered_min / screen_min, 3) if screen_min > 0 else 0.0
        result[day] = {
            "monitored_min": monitored.get(day, 0),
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
    eligible = [v for v in daily.values() if not v["low_coverage"] and v["covered_min"] > 0]
    result = {
        "policy_version": BEHAVIOR_POLICY_VERSION,
        # A single-day factual query can qualify without pretending to be a multi-day trend.
        "required_days": min(MIN_COVERED_DAYS, max(1, (end - start).days + 1)),
        "period": {"start_date": start.isoformat(), "end_date": end.isoformat()},
        "covered_days": len(covered_days),
        "total_days_with_screen": len([v for v in daily.values() if v["screen_min"] > 0]),
        "covered_min": total_covered,
        "screen_min": total_screen,
        "coverage_rate": min(round(total_covered / total_screen, 3), 1.0) if total_screen else 0.0,
        "eligible_days": len(eligible),
        "eligible_min": sum(v["covered_min"] for v in eligible),
        "daily": daily,
    }
    result["sufficient"] = sufficient_coverage(result)
    result["status"] = "sufficient" if result["sufficient"] else "insufficient"
    result["message"] = quality_message(result)
    return result
