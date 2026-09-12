"""版本化固定规则引擎：专业检查提示的唯一触发者。

边界：系统不诊断、不分级、不判断是否就医。提示只能由本引擎按
check_rules.json 中的固定条件触发；每次触发记录规则 id、版本与触发事实，
可审计可回溯。Agent/LLM 不得调用、修改或绕过本模块产生提示。

规则内容（阈值、文案）必须经眼科医生确认后把 confirmed_by_doctor 置为
true 才算正式版本；当前 draft 规则仅用于原型演示链路。
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from app.core.coverage import coverage_summary
from app.storage import loop_repo, repository

RULES_PATH = Path(__file__).resolve().parents[1] / "rules" / "check_rules.json"


def load_rules() -> list[dict[str, Any]]:
    with open(RULES_PATH, encoding="utf-8") as fh:
        return json.load(fh)["rules"]


def evaluate(user_id: int) -> list[dict[str, Any]]:
    """Run all rules; create check prompts for newly satisfied ones.

    幂等：同一规则存在未处理（open）的提示时不重复触发。
    Returns the list of prompts created by this call.
    """
    created: list[dict[str, Any]] = []
    all_prompts = loop_repo.list_check_prompts(user_id)
    open_rule_ids = {p["rule_id"] for p in all_prompts if p["status"] == "open"}
    today = date.today()

    for rule in load_rules():
        if rule["id"] in open_rule_ids:
            continue
        cond = rule["condition"]
        window_days = int(cond.get("window_days", 14))
        # 触发频控：同一规则在自己的观察窗口内只触发一次，处理过就不再重复打扰
        cutoff = (today - timedelta(days=window_days)).isoformat()
        if any(
            p["rule_id"] == rule["id"] and p["triggered_at"][:10] >= cutoff
            for p in all_prompts
        ):
            continue
        start = today - timedelta(days=window_days - 1)
        facts: dict[str, Any] | None = None

        if rule["kind"] == "frequent_blink":
            events = [
                e
                for e in loop_repo.list_candidate_events(user_id, status="confirmed")
                if e["kind"] == "frequent_blink"
                and e["window_end"][:10] >= start.isoformat()
            ]
            observed_days = sum(e["observed_days"] for e in events)
            if (
                len(events) >= cond["min_confirmed_events"]
                and observed_days >= cond["min_observed_days"]
            ):
                facts = {
                    "events": len(events),
                    "observed_days": observed_days,
                    "window_days": window_days,
                }

        elif rule["kind"] == "long_near_use":
            cov = coverage_summary(user_id, start, today)
            covered_days = cov["covered_days"]
            summaries = repository.query_daily_summaries(user_id, start, today)
            screen_days = [s["total_screen_min"] for s in summaries if s["total_screen_min"] > 0]
            avg_screen = round(sum(screen_days) / len(screen_days)) if screen_days else 0
            if (
                cov["sufficient"]
                and covered_days >= cond["min_covered_days"]
                and avg_screen >= cond["avg_daily_screen_min_gte"]
            ):
                facts = {
                    "covered_days": covered_days,
                    "avg_screen_min": avg_screen,
                    "window_days": window_days,
                }

        if facts is not None:
            message = rule["message"].format(**facts)
            prompt = loop_repo.create_check_prompt(
                user_id=user_id,
                rule_id=rule["id"],
                rule_version=rule["version"],
                triggered_at=datetime.now().astimezone().isoformat(),
                facts=facts,
                message=message,
            )
            created.append(prompt)
    return created
