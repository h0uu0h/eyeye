"""主闭环 API：日常感知 → 家长理解 → 医疗决策 → 回流家庭。

三端共用同一份数据，接口只做聚合与呈现粒度的区分。
医疗边界：本模块不产生任何诊断、分级或就医判断；专业检查提示
只能来自 core.rules 的版本化固定规则。
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from app import config
from app.core import camera_status as camera_runtime
from app.core import detect, rules
from app.core.coverage import coverage_summary
from app.storage import loop_repo, repository
from app.tools.query_behavior_stats import query_behavior_stats
from app.tools.query_usage_data import query_usage_data

router = APIRouter(prefix="/loop", tags=["loop"])

USER_ID = 1  # 原型为单机单儿童；多儿童属于账号体系，不在 MVP 范围

STAGE_LABEL = {
    "prevention": "常规预防",
    "risk_watch": "风险观察",
    "myopia_control": "近视控制",
}

FEELING_LABEL = {
    "tired": "眼睛累",
    "dry": "眼睛干",
    "blurry": "看不清",
    "itchy": "眼睛痒",
    "fine": "眼睛舒服",
}


def _today() -> date:
    return date.today()


def _week_range() -> tuple[date, date]:
    end = _today()
    return end - timedelta(days=6), end


# ---------------------------------------------------------------- 采集状态


@router.get("/camera-status")
def camera_status() -> dict[str, Any]:
    status = camera_runtime.read_status()
    return {
        **status,
        "source": config.CAMERA_SOURCE,
        "last_event_at": repository.latest_event_at(
            USER_ID, config.CAMERA_SOURCE, "camera_minute"
        ),
    }


# ---------------------------------------------------------------- 家长端


@router.get("/overview")
def parent_overview() -> dict[str, Any]:
    """家长首页：一句结论、有效观察覆盖、待办、关注事项、本周变化。"""
    start, end = _week_range()
    cov = coverage_summary(USER_ID, start, end)
    usage = query_usage_data(USER_ID, start.isoformat(), end.isoformat())
    behavior = query_behavior_stats(USER_ID, start.isoformat(), end.isoformat())

    # 先跑候选事件检测（真实摄像头数据 → 待家长确认），再跑规则评估；均幂等
    detect.scan(USER_ID)
    rules.evaluate(USER_ID)

    pending_events = loop_repo.list_candidate_events(USER_ID, status="pending")
    open_prompts = loop_repo.list_check_prompts(USER_ID, status="open")
    concerns = loop_repo.list_concerns(USER_ID)
    plan = loop_repo.latest_doctor_plan(USER_ID)
    stage = loop_repo.current_stage(USER_ID)

    week_start_iso = datetime.combine(start, time.min).astimezone().isoformat()
    autonomy = loop_repo.autonomy_breakdown(USER_ID, since=week_start_iso)
    autonomy_total = sum(autonomy.values())

    todos: list[dict[str, Any]] = []
    for event in pending_events:
        todos.append(
            {
                "type": "candidate_event",
                "id": event["id"],
                "title": f"确认观察记录：{event['summary']}",
            }
        )
    for prompt in open_prompts:
        todos.append({"type": "check_prompt", "id": prompt["id"], "title": "查看专业检查提示"})
    if plan and plan.get("review_at") and plan["review_at"] <= end.isoformat():
        todos.append({"type": "review_due", "id": plan["id"], "title": "复查时间已到，安排复查"})

    # 一句结论：只描述有效观察范围内的事实
    if not cov["sufficient"]:
        conclusion = "本周有效观察不足，暂不生成整体结论。"
    elif open_prompts:
        conclusion = "本周观察正常范围内有需要注意的记录，请查看待办中的检查提示。"
    elif autonomy_total > 0 and autonomy["self"] >= autonomy_total / 2:
        conclusion = "本周整体平稳，孩子超过一半的护眼行动是自己完成的。"
    else:
        conclusion = "本周整体平稳，桌面场景内未见需要处理的变化。"

    changes: list[str] = []
    if behavior.get("found"):
        if behavior.get("break_count"):
            changes.append(f"本周记录到 {behavior['break_count']} 次主动离屏休息。")
        if behavior.get("avg_distance_cm"):
            changes.append(f"平均观看距离约 {behavior['avg_distance_cm']} cm（估算值）。")
    if autonomy_total > 0:
        changes.append(
            f"本周完成护眼行动 {autonomy_total} 次，其中自主完成 {autonomy['self']} 次。"
        )
    family_items = loop_repo.list_family_plan_items(USER_ID)
    if family_items:
        family_done = _family_completions(family_items, since=week_start_iso)
        changes.append(
            f"家庭行动计划共 {len(family_items)} 项，本周完成 {sum(family_done.values())} 次。"
        )
    outdoor = repository.query_events(
        USER_ID, start, end, source="watch_mock", event_type="outdoor_session"
    )
    if outdoor:
        outdoor_min = sum(int(e["meta"].get("minutes", 0)) for e in outdoor)
        changes.append(f"手表记录到户外活动约 {outdoor_min} 分钟（演示数据源）。")

    return {
        "stage": {"value": stage, "label": STAGE_LABEL[stage], "set_by": "doctor" if plan else None},
        "conclusion": conclusion,
        "coverage": {
            "covered_min": cov["covered_min"],
            "covered_days": cov["covered_days"],
            "coverage_rate": cov["coverage_rate"],
            "sufficient": cov["sufficient"],
        },
        "todos": todos[:4],
        "concerns": concerns,
        "changes": changes[:3],
        "usage_found": bool(usage.get("found")),
        "plan": _plan_for_parent(plan) if plan else None,
    }


class FeelingIn(BaseModel):
    feeling: Literal["tired", "dry", "blurry", "itchy", "fine"]


@router.post("/feelings", status_code=201)
def add_feeling(payload: FeelingIn) -> dict[str, Any]:
    loop_repo.add_feeling(USER_ID, payload.feeling, source="child_app")
    return {"ok": True, "label": FEELING_LABEL[payload.feeling]}


@router.get("/candidate-events")
def candidate_events() -> dict[str, Any]:
    return {"events": loop_repo.list_candidate_events(USER_ID)}


class EventDecision(BaseModel):
    decision: Literal["confirmed", "dismissed"]


@router.post("/candidate-events/{event_id}/decision")
def decide_candidate_event(event_id: int, payload: EventDecision) -> dict[str, Any]:
    event = loop_repo.set_candidate_event_status(USER_ID, event_id, payload.decision)
    if event is None:
        raise HTTPException(status_code=404, detail="Candidate event not found")
    created = rules.evaluate(USER_ID) if payload.decision == "confirmed" else []
    return {"event": event, "prompts_created": created}


class ConcernIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=2000)
    origin: Literal["parent", "system_event"] = "parent"


@router.post("/concerns", status_code=201)
def create_concern(payload: ConcernIn) -> dict[str, Any]:
    return loop_repo.create_concern(USER_ID, payload.title, payload.description, payload.origin)


@router.get("/concerns")
def concerns() -> dict[str, Any]:
    return {"concerns": loop_repo.list_concerns(USER_ID)}


@router.get("/concerns/{concern_id}")
def concern_detail(concern_id: int) -> dict[str, Any]:
    concern = loop_repo.get_concern(USER_ID, concern_id)
    if concern is None:
        raise HTTPException(status_code=404, detail="Concern not found")
    return concern


class NoteIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


@router.post("/concerns/{concern_id}/notes", status_code=201)
def add_concern_note(concern_id: int, payload: NoteIn) -> dict[str, Any]:
    if loop_repo.get_concern(USER_ID, concern_id) is None:
        raise HTTPException(status_code=404, detail="Concern not found")
    loop_repo.append_concern_timeline(concern_id, "parent_note", payload.content)
    return {"ok": True}


@router.get("/check-prompts")
def check_prompts() -> dict[str, Any]:
    return {"prompts": loop_repo.list_check_prompts(USER_ID)}


@router.post("/check-prompts/{prompt_id}/ack")
def ack_prompt(prompt_id: int) -> dict[str, Any]:
    if not loop_repo.acknowledge_check_prompt(USER_ID, prompt_id):
        raise HTTPException(status_code=404, detail="Prompt not found")
    return {"ok": True}


# ---------------------------------------------------------------- 家庭行动计划


def _family_completions(
    items: list[dict[str, Any]], since: str
) -> dict[int, int]:
    """{item_id: 本周完成次数}，只按稳定计划项 ID 归属。"""
    done: dict[int, int] = {}
    for row in loop_repo.list_actions(USER_ID, since=since):
        item_id = row.get("family_plan_item_id")
        if item_id is not None:
            done[item_id] = done.get(item_id, 0) + 1
    return {item["id"]: done.get(item["id"], 0) for item in items}


CADENCE_LABEL = {"daily": "每天", "weekend": "周末"}


@router.get("/family-plan")
def family_plan() -> dict[str, Any]:
    start, _end = _week_range()
    week_start_iso = datetime.combine(start, time.min).astimezone().isoformat()
    items = loop_repo.list_family_plan_items(USER_ID)
    completions = _family_completions(items, since=week_start_iso)
    return {
        "items": [
            {
                **item,
                "cadence_label": CADENCE_LABEL[item["cadence"]],
                "completed_this_week": completions[item["id"]],
            }
            for item in items
        ]
    }


class FamilyPlanItemIn(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    cadence: Literal["daily", "weekend"] = "daily"

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        title = " ".join(value.split())
        if not title:
            raise ValueError("行动标题不能为空")
        return title


@router.post("/family-plan", status_code=201)
def create_family_plan_item(payload: FamilyPlanItemIn) -> dict[str, Any]:
    return loop_repo.create_family_plan_item(USER_ID, payload.title, payload.cadence)


@router.post("/family-plan/{item_id}/archive")
def archive_family_plan_item(item_id: int) -> dict[str, Any]:
    if not loop_repo.archive_family_plan_item(USER_ID, item_id):
        raise HTTPException(status_code=404, detail="Plan item not found")
    return {"ok": True}


# ---------------------------------------------------------------- 就诊资料包


class PackageIn(BaseModel):
    concern_id: int | None = None


@router.post("/visit-packages", status_code=201)
def create_visit_package(payload: PackageIn) -> dict[str, Any]:
    """把两次就诊之间发生的事压缩成事实摘要；只写事实、来源与覆盖。"""
    end = _today()
    start = end - timedelta(days=13)
    cov = coverage_summary(USER_ID, start, end)
    usage = query_usage_data(USER_ID, start.isoformat(), end.isoformat())
    behavior = query_behavior_stats(USER_ID, start.isoformat(), end.isoformat())
    records = loop_repo.list_medical_records(USER_ID)
    feelings = loop_repo.list_feelings(
        USER_ID, since=datetime.combine(start, time.min).astimezone().isoformat()
    )
    confirmed_events = loop_repo.list_candidate_events(USER_ID, status="confirmed")
    week_start_iso = datetime.combine(start, time.min).astimezone().isoformat()
    autonomy = loop_repo.autonomy_breakdown(USER_ID, since=week_start_iso)
    outdoor = repository.query_events(
        USER_ID, start, end, source="watch_mock", event_type="outdoor_session"
    )

    concern = loop_repo.get_concern(USER_ID, payload.concern_id) if payload.concern_id else None
    prompts = loop_repo.list_check_prompts(USER_ID)

    summary = {
        "period": {"start_date": start.isoformat(), "end_date": end.isoformat()},
        "coverage": {
            "covered_min": cov["covered_min"],
            "covered_days": cov["covered_days"],
            "coverage_rate": cov["coverage_rate"],
            "note": "所有行为结论仅覆盖桌面近距离用眼时段，不代表全天情况。",
        },
        "concern": {"title": concern["title"], "description": concern["description"]}
        if concern
        else None,
        "behavior": {
            "avg_daily_screen_min": usage.get("average_daily_screen_min"),
            "longest_session_min": usage.get("longest_session_min"),
            "blinks_per_min": behavior.get("blinks_per_min") if behavior.get("found") else None,
            "avg_distance_cm": behavior.get("avg_distance_cm") if behavior.get("found") else None,
            "break_count": behavior.get("break_count") if behavior.get("found") else None,
        },
        "outdoor_min": sum(int(e["meta"].get("minutes", 0)) for e in outdoor),
        "outdoor_source": "watch_mock（演示数据源）" if outdoor else None,
        "confirmed_events": [
            {"kind": e["kind"], "summary": e["summary"], "observed_days": e["observed_days"]}
            for e in confirmed_events
        ],
        "check_prompts": [
            {"rule": f"{p['rule_id']}@{p['rule_version']}", "message": p["message"]}
            for p in prompts
        ],
        "feelings": [
            {"felt_at": f["felt_at"][:10], "feeling": FEELING_LABEL.get(f["feeling"], f["feeling"])}
            for f in feelings[:10]
        ],
        "autonomy": autonomy,
        "medical_records": records,
    }

    package = loop_repo.create_visit_package(USER_ID, payload.concern_id, summary)
    if concern:
        loop_repo.append_concern_timeline(
            payload.concern_id, "package", f"生成就诊资料包 #{package['id']}"
        )
        loop_repo.set_concern_status(USER_ID, payload.concern_id, "professional")
    return package


@router.get("/visit-packages")
def visit_packages() -> dict[str, Any]:
    return {"packages": loop_repo.list_visit_packages(USER_ID)}


@router.get("/visit-packages/{package_id}")
def visit_package_detail(package_id: int) -> dict[str, Any]:
    package = loop_repo.get_visit_package(USER_ID, package_id)
    if package is None:
        raise HTTPException(status_code=404, detail="Package not found")
    return package


# ---------------------------------------------------------------- 医生端


@router.get("/doctor/queue")
def doctor_queue() -> dict[str, Any]:
    """临床事件队列：MVP 只有「就诊资料包待回复」一类事件。"""
    user = repository.get_user(USER_ID)
    packages = loop_repo.list_visit_packages(USER_ID)
    return {
        "queue": [
            {
                **package,
                "child_name": user["name"] if user else "演示儿童",
                "event_type": "咨询/就诊",
            }
            for package in packages
        ],
        "hospital_note": "医院病历系统接口待接入；下方检查数据来自演示适配器 hospital_mock。",
    }


class PlanIn(BaseModel):
    package_id: int | None = None
    stage: Literal["prevention", "risk_watch", "myopia_control"]
    doctor_record: str = Field(min_length=1, max_length=4000)
    parent_actions: list[str] = Field(default_factory=list, max_length=8)
    child_actions: list[str] = Field(default_factory=list, max_length=8)
    review_in_days: int | None = Field(default=None, ge=7, le=365)

    @field_validator("doctor_record")
    @classmethod
    def normalize_record(cls, value: str) -> str:
        record = value.strip()
        if not record:
            raise ValueError("医生记录不能为空")
        return record

    @field_validator("parent_actions", "child_actions")
    @classmethod
    def normalize_actions(cls, values: list[str]) -> list[str]:
        normalized: list[str] = []
        for value in values:
            text = " ".join(value.split())
            if not text:
                raise ValueError("行动内容不能为空")
            if len(text) > 200:
                raise ValueError("单条行动不能超过 200 字")
            if text not in normalized:
                normalized.append(text)
        return normalized


@router.post("/doctor/plans", status_code=201)
def create_plan(payload: PlanIn) -> dict[str, Any]:
    """医生录一次计划，三层呈现；阶段在这里由医生确认。"""
    review_at = (
        (_today() + timedelta(days=payload.review_in_days)).isoformat()
        if payload.review_in_days
        else None
    )
    plan = loop_repo.create_doctor_plan(
        USER_ID,
        payload.package_id,
        payload.stage,
        payload.doctor_record,
        [{"text": text} for text in payload.parent_actions],
        [{"text": text} for text in payload.child_actions],
        review_at,
    )
    if payload.package_id:
        package = loop_repo.get_visit_package(USER_ID, payload.package_id)
        if package:
            loop_repo.set_visit_package_status(USER_ID, payload.package_id, "replied")
            if package.get("concern_id"):
                loop_repo.append_concern_timeline(
                    package["concern_id"],
                    "plan",
                    f"医生回复管理计划（阶段：{STAGE_LABEL[payload.stage]}）",
                )
    # 医生已完成本次专业判断，未处理的检查提示随之关闭
    for prompt in loop_repo.list_check_prompts(USER_ID, status="open"):
        loop_repo.acknowledge_check_prompt(USER_ID, prompt["id"])
    return plan


@router.get("/plan")
def current_plan() -> dict[str, Any]:
    plan = loop_repo.latest_doctor_plan(USER_ID)
    return {"plan": _plan_for_parent(plan) if plan else None}


def _plan_for_parent(plan: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": plan["id"],
        "created_at": plan["created_at"][:10],
        "stage": {"value": plan["stage"], "label": STAGE_LABEL[plan["stage"]]},
        "doctor_record": plan["doctor_record"],
        "parent_actions": plan["parent_actions"],
        "child_actions": plan["child_actions"],
        "review_at": plan["review_at"],
    }


# ---------------------------------------------------------------- 儿童端


def _child_action_definitions(
    today: date,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """生成当天可执行行动及稳定身份；同文案的不同来源不再串记录。"""
    plan = loop_repo.latest_doctor_plan(USER_ID)
    actions: list[dict[str, Any]] = []
    doctor_texts: set[str] = set()

    if plan:
        for index, item in enumerate(plan["child_actions"]):
            text = " ".join(str(item.get("text", "")).split())
            if not text or text in doctor_texts:
                continue
            doctor_texts.add(text)
            actions.append(
                {
                    "id": f"doctor:{plan['id']}:{index}",
                    "text": text,
                    "origin": "doctor",
                    "plan_id": plan["id"],
                    "family_plan_item_id": None,
                }
            )

    is_weekend = today.weekday() >= 5
    for item in loop_repo.list_family_plan_items(USER_ID):
        if item["cadence"] == "weekend" and not is_weekend:
            continue
        text = " ".join(item["title"].split())
        if not text:
            continue
        actions.append(
            {
                "id": f"family:{item['id']}",
                "text": text,
                "origin": "family",
                "plan_id": None,
                "family_plan_item_id": item["id"],
            }
        )

    if not actions:
        defaults = [
            ("look-away-1m", "起来望远 1 分钟"),
            ("go-outside", "出门活动一会儿"),
            ("adjust-posture", "调整一下坐姿"),
        ]
        actions.extend(
            {
                "id": f"default:{action_id}",
                "text": text,
                "origin": "default",
                "plan_id": None,
                "family_plan_item_id": None,
            }
            for action_id, text in defaults
        )
    return plan, actions


@router.get("/child/today")
def child_today() -> dict[str, Any]:
    """儿童今日页：当前状态、来自计划的适龄行动、感受表达。"""
    today = _today()
    usage = query_usage_data(USER_ID, today.isoformat(), today.isoformat())
    behavior = query_behavior_stats(USER_ID, today.isoformat(), today.isoformat())
    plan, actions = _child_action_definitions(today)

    today_start = datetime.combine(today, time.min).astimezone().isoformat()
    done_today = {
        row["action_id"]
        for row in loop_repo.list_actions(USER_ID, since=today_start)
        if row.get("action_id")
    }
    feelings_today = loop_repo.list_feelings(USER_ID, since=today_start)

    return {
        "screen_min_today": usage.get("total_screen_min", 0) if usage.get("found") else 0,
        "break_count_today": behavior.get("break_count", 0) if behavior.get("found") else 0,
        "stage_label": STAGE_LABEL[loop_repo.current_stage(USER_ID)],
        "has_doctor_plan": plan is not None,
        "actions": [
            {
                "id": action["id"],
                "text": action["text"],
                "origin": action["origin"],
                "done": action["id"] in done_today,
            }
            for action in actions
        ],
        "feelings_today": [
            FEELING_LABEL.get(f["feeling"], f["feeling"]) for f in feelings_today
        ],
    }


class ActionDone(BaseModel):
    action_id: str = Field(
        min_length=3,
        max_length=120,
        pattern=r"^(doctor:[0-9]+:[0-9]+|family:[0-9]+|default:[a-z0-9-]+)$",
    )
    autonomy: Literal["self", "prompted", "invited", "negotiated"] = "self"


@router.post("/child/actions/complete")
def complete_action(payload: ActionDone) -> dict[str, Any]:
    today = _today()
    _plan, actions = _child_action_definitions(today)
    action = next((item for item in actions if item["id"] == payload.action_id), None)
    if action is None:
        raise HTTPException(status_code=404, detail="Action is not available today")
    result = loop_repo.log_action(
        USER_ID,
        action["plan_id"],
        action["family_plan_item_id"],
        action["id"],
        action["origin"],
        action["text"],
        payload.autonomy,
        today.isoformat(),
    )
    return {"ok": True, **result, "action_id": action["id"]}
