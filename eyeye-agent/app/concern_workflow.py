"""Concern workspace: scoped links to observations, records and doctor replies."""
from datetime import date, timedelta

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app import config
from app.child_scope import child_id
from app.concern_catalog import CATALOG_VERSION, PROBLEMS, knowledge_for
from app.core import camera_status, detect, rules
from app.core.coverage import coverage_summary
from app.loop_api import Page, _paginate
from app.storage import db, loop_repo
from app.tools.query_behavior_stats import query_behavior_stats
from app.tools.query_usage_data import query_usage_data

router = APIRouter(prefix="/loop", tags=["concerns"])


@router.get("/concern-problems")
def problem_catalog():
    return {"version": CATALOG_VERSION, "problems": list(PROBLEMS.values())}


class ObservationIn(BaseModel):
    problem_id: str
    enabled: bool


@router.patch("/concerns/{identifier}/observation")
def update_observation(identifier: int, payload: ObservationIn):
    concern = loop_repo.get_concern(child_id(), identifier)
    if concern is None:
        raise HTTPException(404, "关注事项不存在或不属于当前儿童")
    problem = PROBLEMS.get(payload.problem_id)
    if problem is None or (payload.enabled and not problem["observation_supported"]):
        raise HTTPException(422, "请选择支持的观察问题")
    if concern["problem_id"] and concern["problem_id"] != payload.problem_id:
        raise HTTPException(409, "已有关注事项不能更换问题类型，请新建关注事项")
    with db.connection() as conn:
        conn.execute("UPDATE concerns SET problem_id=?,observation_enabled=? WHERE id=? AND user_id=?", (payload.problem_id, int(payload.enabled), identifier, child_id()))
        conn.commit()
    loop_repo.append_concern_timeline(identifier, "observation_setting", f"观察问题：{problem['title']}；" + ("家长启用了机器人辅助观察" if payload.enabled else "家长暂停了机器人辅助观察，已有记录保留"))
    return {"ok": True}


def prompt_context(prompt):
    rule = next((rule for rule in rules.load_rules() if rule["id"] == prompt["rule_id"] and rule["version"] == prompt["rule_version"]), None)
    return {**prompt, "problem_id": rule["kind"] if rule else None,
            "rule_reviewed": bool(rule and rule.get("confirmed_by_doctor")),
            "knowledge": knowledge_for(rule["kind"] if rule else None)}


@router.get("/check-prompts/{identifier}")
def prompt_detail(identifier: int):
    prompt = next((item for item in loop_repo.list_check_prompts(child_id()) if item["id"] == identifier), None)
    if prompt is None:
        raise HTTPException(404, "检查提示不存在或不属于当前儿童")
    return prompt_context(prompt)


@router.get("/candidate-events/{identifier}")
def event_detail(identifier: int):
    event = next((item for item in loop_repo.list_candidate_events(child_id()) if item["id"] == identifier), None)
    if event is None:
        raise HTTPException(404, "观察记录不存在或不属于当前儿童")
    return {**event, "clips": [], "clip_status": "not_connected"}


@router.get("/concerns/{identifier}/workspace")
def workspace(identifier: int, event_page: Page = 1, timeline_page: Page = 1,
              record_page: Page = 1, reply_page: Page = 1, prompt_page: Page = 1):
    concern = loop_repo.get_concern(child_id(), identifier)
    if concern is None:
        raise HTTPException(404, "关注事项不存在或不属于当前儿童")
    problem = PROBLEMS.get(concern.get("problem_id"))
    enabled = bool(concern["observation_enabled"] and problem and problem["observation_supported"])
    end = date.today()
    start = end - timedelta(days=13)
    coverage = None
    trend = []
    if enabled:
        detect.scan(child_id())
        rules.evaluate(child_id())
        coverage = coverage_summary(child_id(), start, end)
        result = query_usage_data(child_id(), start.isoformat(), end.isoformat()) if problem["id"] == "long_near_use" else query_behavior_stats(child_id(), start.isoformat(), end.isoformat())
        for item in result.get("daily", []):
            daily_cov = coverage["daily"].get(item["date"], {})
            valid = coverage["sufficient"] and not daily_cov.get("low_coverage", True)
            trend.append({"date": item["date"], "value": item.get(problem["metric"]) if valid else None,
                          "covered_min": daily_cov.get("covered_min", 0), "coverage_rate": daily_cov.get("coverage_rate", 0)})
    events = loop_repo.list_candidate_events(child_id())
    prompts = [prompt_context(item) for item in loop_repo.list_check_prompts(child_id())]
    # Only an enabled, explicit topic may associate new records automatically.
    # Pause keeps links already collected; legacy concerns are never guessed from their title.
    with db.connection() as conn:
        if enabled:
            for event in events:
                if event["kind"] == problem["event_kind"] and event["window_end"] >= start.isoformat():
                    conn.execute("INSERT OR IGNORE INTO concern_event_links VALUES (?,?)", (identifier, event["id"]))
            for prompt in prompts:
                if prompt["problem_id"] == problem["id"] and prompt["triggered_at"][:10] >= start.isoformat():
                    conn.execute("INSERT OR IGNORE INTO concern_prompt_links VALUES (?,?)", (identifier, prompt["id"]))
            conn.commit()
        event_ids = {row["event_id"] for row in conn.execute("SELECT event_id FROM concern_event_links WHERE concern_id=?", (identifier,))}
        prompt_ids = {row["prompt_id"] for row in conn.execute("SELECT prompt_id FROM concern_prompt_links WHERE concern_id=?", (identifier,))}
    linked_events = [event for event in events if event["id"] in event_ids]
    linked_prompts = [prompt for prompt in prompts if prompt["id"] in prompt_ids]
    packages = [package for package in loop_repo.list_visit_packages(child_id()) if package["concern_id"] == identifier]
    replies = _paginate(packages, reply_page, 4, "items")
    replies["items"] = [loop_repo.get_visit_package(child_id(), package["id"]) for package in replies["items"]]
    timeline = list(reversed(concern.pop("timeline")))
    return {
        "concern": concern, "problem": problem, "knowledge": knowledge_for(concern.get("problem_id")),
        "observation": {"enabled": enabled, "source": config.CAMERA_SOURCE, "device": camera_status.read_status(),
                        "period": {"start_date": start.isoformat(), "end_date": end.isoformat()}, "coverage": coverage,
                        "trend": trend, "metric_label": problem["observation_label"] if problem else "尚未设置观察问题", "unit": problem["unit"] if problem else ""},
        "events": _paginate(linked_events, event_page, 4, "items"),
        "prompts": _paginate(linked_prompts, prompt_page, 4, "items"),
        "timeline": _paginate(timeline, timeline_page, 6, "items"),
        "records": _paginate(loop_repo.list_medical_records(child_id()), record_page, 4, "items"),
        "replies": replies, "clips": [], "clip_status": "not_connected",
    }
