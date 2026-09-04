"""候选事件检测：从摄像头分钟数据里发现「特殊表现」候选。

边界（与 rules.py 同级的产品合规约束）：
- 只做客观描述（相对本人基线的偏离），不诊断、不分级、不判断是否就医；
- 单次候选不对外：检测结果必须经家长确认（candidate_events.status）才参与
  后续规则评估与医生摘要；
- 阈值全部是工程默认值【待真实数据校准】，写死在本模块顶部，LLM 不可修改。

与 seed 演示数据的关系：seed_loop_demo.py 不再手工编造待确认事件，
而是铺完摄像头分钟数据后调用本模块，让演示链路走真实检测路径。
"""

from __future__ import annotations

import statistics
from datetime import date, timedelta
from typing import Any

from app import config
from app.core.coverage import PRESENCE_THRESHOLD
from app.storage import loop_repo, repository

WINDOW_DAYS = 7
# 计算个人基线所需的最少有效观察分钟数；不足则不产生任何候选
BASELINE_MIN_MINUTES = 120
# 高于基线该倍数的分钟记为异常分钟（工程默认，待校准）
ANOMALY_FACTOR = 1.5
# 一天内异常分钟达到该数量记为一个异常观察日
ANOMALY_MINUTES_PER_DAY = 15
# 窗口内异常观察日达到该数量才生成候选事件
MIN_ANOMALY_DAYS = 3


def scan(user_id: int, source: str | None = None) -> list[dict[str, Any]]:
    """扫描最近 WINDOW_DAYS 天的摄像头数据，生成待家长确认的候选事件。

    幂等：同类候选已有 pending 时不重复生成；同一观察窗口只生成一次
    （以已有事件的 window_end 判断，处理过的窗口不再触发）。
    Returns the list of candidate events created by this call.
    """
    camera_source = source or config.CAMERA_SOURCE
    end = date.today()
    start = end - timedelta(days=WINDOW_DAYS - 1)

    existing = loop_repo.list_candidate_events(user_id)
    for event in existing:
        if event["kind"] == "frequent_blink" and event["status"] == "pending":
            return []
        # 已处理的事件覆盖到的日期不再参与新窗口，避免同一段数据反复打扰
        if event["kind"] == "frequent_blink" and event["window_end"] >= start.isoformat():
            return []

    minutes = repository.query_events(
        user_id, start, end, source=camera_source, event_type="camera_minute"
    )
    valid = [
        row
        for row in minutes
        if float(row["meta"].get("presence_ratio", 0.0)) >= PRESENCE_THRESHOLD
        and row["meta"].get("blink_count") is not None
    ]
    if len(valid) < BASELINE_MIN_MINUTES:
        return []

    baseline = statistics.median(int(row["meta"]["blink_count"]) for row in valid)
    if baseline <= 0:
        return []
    threshold = baseline * ANOMALY_FACTOR

    per_day_anomalies: dict[str, int] = {}
    per_day_minutes: dict[str, int] = {}
    for row in valid:
        day = row["started_at"][:10]
        per_day_minutes[day] = per_day_minutes.get(day, 0) + 1
        if int(row["meta"]["blink_count"]) >= threshold:
            per_day_anomalies[day] = per_day_anomalies.get(day, 0) + 1

    anomaly_days = sorted(
        day
        for day, count in per_day_anomalies.items()
        if count >= ANOMALY_MINUTES_PER_DAY
    )
    if len(anomaly_days) < MIN_ANOMALY_DAYS:
        return []

    covered_min = sum(per_day_minutes[day] for day in anomaly_days)
    summary = (
        f"{len(anomaly_days)} 个有效观察日出现眨眼频率明显高于本人基线的时段"
        f"（基线约 {round(baseline)} 次/分，异常分钟 ≥ 基线的 {ANOMALY_FACTOR} 倍）"
    )
    event_id = loop_repo.add_candidate_event(
        user_id,
        kind="frequent_blink",
        window_start=anomaly_days[0],
        window_end=anomaly_days[-1],
        observed_days=len(anomaly_days),
        covered_min=covered_min,
        summary=summary,
        status="pending",
    )
    if event_id is None:
        # Another scan committed the same observation window first.
        return []
    return [
        {
            "id": event_id,
            "kind": "frequent_blink",
            "window_start": anomaly_days[0],
            "window_end": anomaly_days[-1],
            "observed_days": len(anomaly_days),
            "summary": summary,
        }
    ]
