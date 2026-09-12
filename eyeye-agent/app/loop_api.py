"""主闭环 API：日常感知 → 家长理解 → 医疗决策 → 回流家庭。

三端共用同一份数据，接口只做聚合与呈现粒度的区分。
医疗边界：本模块不产生任何诊断、分级或就医判断；专业检查提示
只能来自 core.rules 的版本化固定规则。
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field, field_validator, model_validator

from app import config
from app.concern_catalog import PROBLEMS
from app.child_scope import child_id
from app.core import camera_status as camera_runtime
from app.core import detect, rules
from app.core.coverage import coverage_summary
from app.storage import db, loop_repo, repository
from app.tools.query_behavior_stats import query_behavior_stats
from app.tools.query_usage_data import query_usage_data

router = APIRouter(prefix="/loop", tags=["loop"])

Page = Annotated[int, Query(ge=1, le=10_000)]
PageSize = Annotated[int, Query(ge=1, le=50)]

STAGE_LABEL = {
    "prevention": "常规预防",
    "risk_watch": "风险观察",
    "myopia_control": "近视防控",
}

FEELING_LABEL = {
    "tired": "眼睛累",
    "dry": "眼睛干",
    "blurry": "看不清",
    "itchy": "眼睛痒",
    "fine": "眼睛舒服",
    "unwilling": "现在不想做",
}


def _today() -> date:
    return date.today()


def _week_range() -> tuple[date, date]:
    end = _today()
    return end - timedelta(days=6), end


def _paginate(
    items: list[dict[str, Any]], page: int, page_size: int, key: str
) -> dict[str, Any]:
    """Return the shared prototype paging contract used by every list API."""
    total = len(items)
    total_pages = max(1, (total + page_size - 1) // page_size)
    normalized_page = min(page, total_pages)
    start = (normalized_page - 1) * page_size
    return {
        key: items[start : start + page_size],
        "pagination": {
            "page": normalized_page,
            "page_size": page_size,
            "total": total,
            "total_pages": total_pages,
        },
    }


# ---------------------------------------------------------------- 采集状态


@router.get("/camera-status")
def camera_status() -> dict[str, Any]:
    status = camera_runtime.read_status()
    return {
        **status,
        "source": config.CAMERA_SOURCE,
        "last_event_at": repository.latest_event_at(
            child_id(), config.CAMERA_SOURCE, "camera_minute"
        ),
    }


# ---------------------------------------------------------------- 家长端


@router.get("/overview")
def parent_overview() -> dict[str, Any]:
    """家长首页：一句结论、有效观察覆盖、待办、关注事项、本周变化。"""
    start, end = _week_range()
    cov = coverage_summary(child_id(), start, end)
    usage = query_usage_data(child_id(), start.isoformat(), end.isoformat())
    behavior = query_behavior_stats(child_id(), start.isoformat(), end.isoformat())

    # 先跑候选事件检测（真实摄像头数据 → 待家长确认），再跑规则评估；均幂等
    detect.scan(child_id())
    rules.evaluate(child_id())

    pending_events = loop_repo.list_candidate_events(child_id(), status="pending")
    open_prompts = loop_repo.list_check_prompts(child_id(), status="open")
    concerns = loop_repo.list_concerns(child_id())
    plan = loop_repo.latest_doctor_plan(child_id())
    stage = loop_repo.current_stage(child_id())

    week_start_iso = datetime.combine(start, time.min).astimezone().isoformat()
    autonomy = loop_repo.autonomy_breakdown(child_id(), since=week_start_iso)
    autonomy_total = sum(autonomy.values())

    todos: list[dict[str, Any]] = []
    for event in pending_events:
        todos.append(
            {
                "type": "candidate_event",
                "id": event["id"],
                "title": f"确认观察记录：{event['summary']}",
                # 结构化事实，前端据此生成家长可读文案；summary 保留统计口径供详情使用
                "kind": event["kind"],
                "observed_days": event["observed_days"],
                "window_start": event["window_start"],
                "window_end": event["window_end"],
                "summary": event["summary"],
            }
        )
    for prompt in open_prompts:
        todos.append(
            {
                "type": "check_prompt",
                "id": prompt["id"],
                "title": "查看专业检查提示",
                "message": prompt["message"],
                "rule_id": prompt["rule_id"],
            }
        )
    if plan and plan.get("review_at") and plan["review_at"] <= end.isoformat():
        todos.append(
            {
                "type": "review_due",
                "id": plan["id"],
                "title": "复查时间已到，安排复查",
                "review_at": plan["review_at"],
            }
        )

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
    # 家庭行动只给结构化汇总，首页压成一行状态；明细与管理在弹层里
    family_items = loop_repo.list_family_plan_items(child_id())
    family_done = _family_completions(family_items, since=week_start_iso)
    outdoor = repository.query_events(
        child_id(), start, end, source="watch_mock", event_type="outdoor_session"
    )
    if outdoor:
        outdoor_min = sum(int(e["meta"].get("minutes", 0)) for e in outdoor)
        changes.append(f"手表记录到户外活动约 {outdoor_min} 分钟（演示数据源）。")

    return {
        "stage": {"value": stage, "label": STAGE_LABEL[stage], "set_by": "doctor" if plan else None},
        "conclusion": conclusion,
        "coverage": cov,
        "todos": todos[:2],
        "todo_total": len(todos),
        "concerns": concerns,
        "changes": changes[:3],
        "family_plan": {
            "total": len(family_items),
            "completed_this_week": sum(family_done.values()),
        },
        "usage_found": bool(usage.get("found")),
        "plan": _plan_for_parent(plan) if plan else None,
    }


class FeelingIn(BaseModel):
    feeling: Literal["tired", "dry", "blurry", "itchy", "fine", "unwilling"]


@router.post("/feelings", status_code=201)
def add_feeling(payload: FeelingIn) -> dict[str, Any]:
    loop_repo.add_feeling(child_id(), payload.feeling, source="child_app")
    return {"ok": True, "label": FEELING_LABEL[payload.feeling]}


@router.get("/candidate-events")
def candidate_events(page: Page = 1, page_size: PageSize = 10, status: Literal["pending", "confirmed", "dismissed"] | None = None) -> dict[str, Any]:
    return _paginate(loop_repo.list_candidate_events(child_id(), status), page, page_size, "events")


class EventDecision(BaseModel):
    decision: Literal["confirmed", "dismissed"]


@router.post("/candidate-events/{event_id}/decision")
def decide_candidate_event(event_id: int, payload: EventDecision) -> dict[str, Any]:
    event = loop_repo.set_candidate_event_status(child_id(), event_id, payload.decision)
    if event is None:
        raise HTTPException(status_code=404, detail="Candidate event not found")
    created = rules.evaluate(child_id()) if payload.decision == "confirmed" else []
    return {"event": event, "prompts_created": created}


class ConcernIn(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=2000)
    origin: Literal["parent", "system_event"] = "parent"
    problem_id: str | None = None
    observation_enabled: bool = False
    source_event_id: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def validate_topic(self):
        if self.problem_id is not None and self.problem_id not in PROBLEMS:
            raise ValueError("请从问题库中选择关注的问题")
        if not self.problem_id and not (self.title or "").strip():
            raise ValueError("请选择问题或填写关注事项")
        if self.observation_enabled and not PROBLEMS.get(self.problem_id, {}).get("observation_supported"):
            raise ValueError("这个问题目前仅支持家长记录")
        if self.source_event_id and not self.problem_id:
            raise ValueError("关联观察记录前请先选择问题")
        return self


@router.post("/concerns", status_code=201)
def create_concern(payload: ConcernIn) -> dict[str, Any]:
    if payload.source_event_id:
        event = next((event for event in loop_repo.list_candidate_events(child_id()) if event["id"] == payload.source_event_id), None)
        if event is None:
            raise HTTPException(404, "观察记录不属于当前儿童")
        if event["status"] != "confirmed" or event["kind"] != PROBLEMS[payload.problem_id]["event_kind"]:
            raise HTTPException(422, "请选择与已确认记录对应的问题")
    return loop_repo.create_concern(
        child_id(), PROBLEMS[payload.problem_id]["title"] if payload.problem_id else payload.title.strip(),
        (payload.description or "").strip() or None, "system_event" if payload.source_event_id else payload.origin,
        payload.problem_id, payload.observation_enabled, payload.source_event_id,
    )


@router.get("/concerns")
def concerns(page: Page = 1, page_size: PageSize = 6) -> dict[str, Any]:
    return _paginate(loop_repo.list_concerns(child_id()), page, page_size, "concerns")


@router.get("/concerns/{concern_id}")
def concern_detail(concern_id: int) -> dict[str, Any]:
    concern = loop_repo.get_concern(child_id(), concern_id)
    if concern is None:
        raise HTTPException(status_code=404, detail="Concern not found")
    return concern


class NoteIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


@router.post("/concerns/{concern_id}/notes", status_code=201)
def add_concern_note(concern_id: int, payload: NoteIn) -> dict[str, Any]:
    if loop_repo.get_concern(child_id(), concern_id) is None:
        raise HTTPException(status_code=404, detail="Concern not found")
    loop_repo.append_concern_timeline(concern_id, "parent_note", payload.content)
    return {"ok": True}


@router.get("/check-prompts")
def check_prompts(page: Page = 1, page_size: PageSize = 10, status: Literal["open", "acknowledged"] | None = None) -> dict[str, Any]:
    return _paginate(loop_repo.list_check_prompts(child_id(), status), page, page_size, "prompts")


@router.post("/check-prompts/{prompt_id}/ack")
def ack_prompt(prompt_id: int) -> dict[str, Any]:
    if not loop_repo.acknowledge_check_prompt(child_id(), prompt_id):
        raise HTTPException(status_code=404, detail="Prompt not found")
    return {"ok": True}


# ---------------------------------------------------------------- 家庭行动计划


def _family_completions(
    items: list[dict[str, Any]], since: str
) -> dict[int, int]:
    """{item_id: 本周完成次数}，只按稳定计划项 ID 归属。"""
    done: dict[int, int] = {}
    for row in loop_repo.list_actions(child_id(), since=since):
        item_id = row.get("family_plan_item_id")
        if item_id is not None:
            done[item_id] = done.get(item_id, 0) + 1
    return {item["id"]: done.get(item["id"], 0) for item in items}


CADENCE_LABEL = {"daily": "每天", "weekend": "周末"}


@router.get("/family-plan")
def family_plan(page: Page = 1, page_size: PageSize = 6) -> dict[str, Any]:
    start, _end = _week_range()
    week_start_iso = datetime.combine(start, time.min).astimezone().isoformat()
    items = loop_repo.list_family_plan_items(child_id())
    completions = _family_completions(items, since=week_start_iso)
    enriched = [
        {
            **item,
            "cadence_label": CADENCE_LABEL[item["cadence"]],
            "completed_this_week": completions[item["id"]],
        }
        for item in items
    ]
    return _paginate(enriched, page, page_size, "items")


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
    return loop_repo.create_family_plan_item(child_id(), payload.title, payload.cadence)


@router.post("/family-plan/{item_id}/archive")
def archive_family_plan_item(item_id: int) -> dict[str, Any]:
    if not loop_repo.archive_family_plan_item(child_id(), item_id):
        raise HTTPException(status_code=404, detail="Plan item not found")
    return {"ok": True}


# ---------------------------------------------------------------- 就诊资料包


class PackageIn(BaseModel):
    concern_id: int | None = None
    prompt_id: int | None = None
    question: str | None = Field(default=None, max_length=1000)
    shared_sections: list[
        Literal["concern", "behavior", "medical_records", "feelings", "representative_events"]
    ] = Field(default_factory=list, max_length=5)

    @field_validator("question")
    @classmethod
    def normalize_question(cls, value: str | None) -> str | None:
        if value is None:
            return None
        question = " ".join(value.split())
        return question or None


@router.post("/visit-packages", status_code=201)
def create_visit_package(payload: PackageIn) -> dict[str, Any]:
    """把两次就诊之间发生的事压缩成事实摘要；只写事实、来源与覆盖。"""
    if payload.question and not payload.shared_sections:
        raise HTTPException(status_code=422, detail="Consultation requires at least one shared section")
    if payload.question and (payload.concern_id or payload.prompt_id) and "concern" not in payload.shared_sections:
        raise HTTPException(422, "关联关注事项或检查提示时，需要确认共享本次问题与关注事项")
    end = _today()
    start = end - timedelta(days=13)
    cov = coverage_summary(child_id(), start, end)
    usage = query_usage_data(child_id(), start.isoformat(), end.isoformat())
    behavior = query_behavior_stats(child_id(), start.isoformat(), end.isoformat())
    records = loop_repo.list_medical_records(child_id())
    feelings = loop_repo.list_feelings(
        child_id(), since=datetime.combine(start, time.min).astimezone().isoformat()
    )
    confirmed_events = loop_repo.list_candidate_events(child_id(), status="confirmed")
    week_start_iso = datetime.combine(start, time.min).astimezone().isoformat()
    autonomy = loop_repo.autonomy_breakdown(child_id(), since=week_start_iso)
    outdoor = repository.query_events(
        child_id(), start, end, source="watch_mock", event_type="outdoor_session"
    )

    concern = loop_repo.get_concern(child_id(), payload.concern_id) if payload.concern_id else None
    prompts = loop_repo.list_check_prompts(child_id())
    if payload.concern_id and concern is None:
        raise HTTPException(404, "关注事项不属于当前儿童")
    if payload.prompt_id and not any(item["id"] == payload.prompt_id for item in prompts):
        raise HTTPException(404, "检查提示不属于当前儿童")

    if concern:
        with db.connection() as conn:
            event_ids = {row["event_id"] for row in conn.execute("SELECT event_id FROM concern_event_links WHERE concern_id=?", (payload.concern_id,))}
            prompt_ids = {row["prompt_id"] for row in conn.execute("SELECT prompt_id FROM concern_prompt_links WHERE concern_id=?", (payload.concern_id,))}
        confirmed_events = [event for event in confirmed_events if event["id"] in event_ids]
        prompts = [prompt for prompt in prompts if prompt["id"] in prompt_ids or prompt["id"] == payload.prompt_id]
    elif payload.prompt_id:
        prompts = [prompt for prompt in prompts if prompt["id"] == payload.prompt_id]

    consultation_mode = bool(payload.question)
    share_all = not consultation_mode
    summary = {
        "consultation": {
            "question": payload.question,
            "shared_sections": payload.shared_sections,
            "consent_confirmed": bool(payload.question),
        }
        if payload.question
        else None,
        "period": {"start_date": start.isoformat(), "end_date": end.isoformat()},
        "coverage": {
            **cov,
            "note": "所有行为结论仅覆盖桌面近距离用眼时段，不代表全天情况。",
        }
        if share_all or "behavior" in payload.shared_sections
        else {"covered_min": 0, "covered_days": 0, "coverage_rate": 0, "note": "家长未授权共享行为摘要。"},
        "concern": {
            "title": concern["title"],
            "description": concern["description"],
            "parent_notes": [
                {"happened_at": item["happened_at"], "content": item["content"]}
                for item in concern["timeline"] if item["kind"] == "parent_note"
            ],
        }
        if concern and (share_all or "concern" in payload.shared_sections)
        else None,
        "behavior": {
            "avg_daily_screen_min": usage.get("average_daily_screen_min"),
            "longest_session_min": usage.get("longest_session_min"),
            "blinks_per_min": behavior.get("blinks_per_min") if behavior.get("found") else None,
            "avg_distance_cm": behavior.get("avg_distance_cm") if behavior.get("found") else None,
            "break_count": behavior.get("break_count") if behavior.get("found") else None,
        }
        if share_all or "behavior" in payload.shared_sections
        else {
            "avg_daily_screen_min": None,
            "longest_session_min": None,
            "blinks_per_min": None,
            "avg_distance_cm": None,
            "break_count": None,
        },
        "outdoor_min": sum(int(e["meta"].get("minutes", 0)) for e in outdoor)
        if share_all or "behavior" in payload.shared_sections
        else 0,
        "outdoor_source": "watch_mock（演示数据源）"
        if outdoor and (share_all or "behavior" in payload.shared_sections)
        else None,
        "confirmed_events": [
            {"kind": e["kind"], "summary": e["summary"], "observed_days": e["observed_days"]}
            for e in confirmed_events
            if share_all or "representative_events" in payload.shared_sections
        ],
        "check_prompts": [
            {"rule": f"{p['rule_id']}@{p['rule_version']}", "message": p["message"]}
            for p in prompts
            if share_all or "concern" in payload.shared_sections
        ],
        "feelings": [
            {"felt_at": f["felt_at"][:10], "feeling": FEELING_LABEL.get(f["feeling"], f["feeling"])}
            for f in feelings[:10]
            if share_all or "feelings" in payload.shared_sections
        ],
        "autonomy": autonomy if share_all or "behavior" in payload.shared_sections else {},
        "medical_records": [
            record
            for record in records
            if (share_all or "medical_records" in payload.shared_sections)
            and (
                record["record_type"] != "uploaded"
                or record["data"].get("review_status") == "已核对"
            )
        ],
    }

    package = loop_repo.create_visit_package(child_id(), payload.concern_id, summary)
    if concern:
        loop_repo.append_concern_timeline(
            payload.concern_id, "package", f"生成就诊资料包 #{package['id']}"
        )
        loop_repo.set_concern_status(child_id(), payload.concern_id, "professional")
    if payload.prompt_id is not None:
        loop_repo.acknowledge_check_prompt(child_id(), payload.prompt_id)
    return package


@router.get("/visit-packages")
def visit_packages(page: Page = 1, page_size: PageSize = 6, box: Literal["outbox", "inbox"] = "outbox") -> dict[str, Any]:
    """信箱视图：发件箱 = 全部已发出的资料包；收件箱 = 医生已回信的资料包。"""
    packages = loop_repo.list_visit_packages(child_id())
    if box == "inbox":
        packages = [package for package in packages if package["status"] == "replied"]
    return _paginate(packages, page, page_size, "packages")


def _appointment_slots() -> list[dict[str, str]]:
    base = _today()
    slots: list[dict[str, str]] = []
    for offset, hour in ((2, 16), (3, 10), (5, 14), (8, 9), (10, 15), (12, 11)):
        starts = datetime.combine(base + timedelta(days=offset), time(hour)).astimezone()
        slots.append({
            "starts_at": starts.isoformat(),
            "label": starts.strftime("%m 月 %d 日 %H:%M"),
            "doctor_name": "林医生",
        })
    return slots


@router.get("/appointment-slots")
def appointment_slots(page: Page = 1, page_size: PageSize = 3) -> dict[str, Any]:
    booked = {item["starts_at"] for item in loop_repo.list_appointments(child_id()) if item["status"] == "booked"}
    return {
        **_paginate([{**slot, "available": slot["starts_at"] not in booked} for slot in _appointment_slots()], page, page_size, "slots"),
        "source": "clinic_schedule_mock",
        "note": "演示排班；真实预约需要接入医院接口后再次确认。",
    }


class AppointmentIn(BaseModel):
    package_id: int | None = None
    doctor_name: Literal["林医生"] = "林医生"
    starts_at: str = Field(min_length=20, max_length=40)


@router.get("/appointments")
def appointments(page: Page = 1, page_size: PageSize = 4) -> dict[str, Any]:
    return _paginate(loop_repo.list_appointments(child_id()), page, page_size, "appointments")


@router.post("/appointments", status_code=201)
def create_appointment(payload: AppointmentIn) -> dict[str, Any]:
    allowed = {slot["starts_at"] for slot in _appointment_slots()}
    if payload.starts_at not in allowed:
        raise HTTPException(status_code=422, detail="Appointment slot is no longer available")
    if payload.package_id is not None and loop_repo.get_visit_package(child_id(), payload.package_id) is None:
        raise HTTPException(status_code=404, detail="Package not found")
    for item in loop_repo.list_appointments(child_id()):
        if item["starts_at"] == payload.starts_at and item["status"] == "booked":
            raise HTTPException(status_code=409, detail="Appointment slot already booked")
    try:
        return loop_repo.create_appointment(
            child_id(), payload.package_id, payload.doctor_name, payload.starts_at
        )
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@router.post("/appointments/{appointment_id}/cancel")
def cancel_appointment(appointment_id: int) -> dict[str, Any]:
    appointment = next(
        (item for item in loop_repo.list_appointments(child_id()) if item["id"] == appointment_id),
        None,
    )
    if appointment is None:
        raise HTTPException(status_code=404, detail="Appointment not found")
    if appointment.get("recheck_id"):
        raise HTTPException(status_code=409, detail="已经到诊，不能取消预约；请完成本次复查计划")
    if appointment["status"] != "booked":
        return {"ok": True, "appointment": appointment}
    try:
        updated = loop_repo.set_appointment_status(child_id(), appointment_id, "cancelled")
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    return {"ok": True, "appointment": updated}


class DemoRecordIn(BaseModel):
    file_name: str = Field(min_length=1, max_length=160)

    @field_validator("file_name")
    @classmethod
    def normalize_file_name(cls, value: str) -> str:
        name = " ".join(value.split())
        if not name:
            raise ValueError("文件名不能为空")
        return name


@router.get("/records")
def records(
    page: Page = 1,
    page_size: PageSize = 6,
    record_type: Literal["all", "exam", "uploaded"] = "all",
    query: Annotated[str, Query(max_length=80)] = "",
) -> dict[str, Any]:
    """Paginated archive surface; imported files keep mock recognition beside the original."""
    items = loop_repo.list_medical_records(child_id())
    if record_type != "all":
        items = [item for item in items if item["record_type"] == record_type]
    normalized_query = query.strip().casefold()
    if normalized_query:
        items = [
            item
            for item in items
            if normalized_query
            in " ".join(
                [
                    item["record_date"],
                    item["record_type"],
                    item["source"],
                    *[str(value) for value in item["data"].values()],
                ]
            ).casefold()
        ]
    return _paginate(items, page, page_size, "records")


@router.post("/records/import-demo", status_code=201)
def import_demo_record(payload: DemoRecordIn) -> dict[str, Any]:
    """Prototype upload boundary: retain the named original and return editable mock OCR."""
    record_id = loop_repo.add_medical_record(
        child_id(),
        _today().isoformat(),
        "uploaded",
        "parent_upload_mock",
        {
            "original_name": payload.file_name,
            "review_status": "待家长核对",
            "hospital": "待识别",
            "va_right": "5.0",
            "va_left": "5.0",
            "se_right": "+0.25D",
            "se_left": "+0.25D",
            "axial_right": "23.0mm",
            "axial_left": "23.1mm",
            "note": "原型假数据：已保留原件名，识别结果需要家长核对后才能进入医生摘要。",
        },
    )
    return {"id": record_id, "status": "recognized_mock", "file_name": payload.file_name}


@router.post("/records/{record_id}/confirm")
def confirm_demo_record(record_id: int) -> dict[str, Any]:
    record = loop_repo.get_medical_record(child_id(), record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    if record["record_type"] != "uploaded":
        raise HTTPException(status_code=409, detail="Only uploaded records require confirmation")
    data = {**record["data"], "review_status": "已核对"}
    loop_repo.update_medical_record_data(child_id(), record_id, data)
    return {"ok": True, "record": {**record, "data": data}}


@router.get("/visit-packages/{package_id}")
def visit_package_detail(package_id: int) -> dict[str, Any]:
    package = loop_repo.get_visit_package(child_id(), package_id)
    if package is None:
        raise HTTPException(status_code=404, detail="Package not found")
    return package


# ---------------------------------------------------------------- 医生端


@router.get("/doctor/queue")
def doctor_queue(page: Page = 1, page_size: PageSize = 6) -> dict[str, Any]:
    """临床事件队列：MVP 只有「就诊资料包待回复」一类事件。"""
    user = repository.get_user(child_id())
    packages = loop_repo.list_visit_packages(child_id())
    result = _paginate(
        [
            {
                **package,
                "child_name": user["name"] if user else "演示儿童",
                "event_type": "到诊复查" if package.get("recheck_id") else "咨询/就诊",
            }
            for package in packages
        ],
        page,
        page_size,
        "queue",
    )
    result["hospital_note"] = "医院病历系统接口待接入；下方检查数据来自演示适配器 hospital_mock。"
    result["pending_total"] = sum(package["status"] == "ready" for package in packages)
    return result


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
    if payload.package_id is not None:
        package = loop_repo.get_visit_package(child_id(), payload.package_id)
        if package is None:
            raise HTTPException(status_code=404, detail="Package not found")
        if package["status"] == "replied":
            raise HTTPException(status_code=409, detail="Package already has a doctor plan")
    review_at = (
        (_today() + timedelta(days=payload.review_in_days)).isoformat()
        if payload.review_in_days
        else None
    )
    try:
        plan = loop_repo.create_doctor_plan(
            child_id(), payload.package_id, payload.stage, payload.doctor_record,
            [{"text": text} for text in payload.parent_actions],
            [{"text": text} for text in payload.child_actions], review_at,
        )
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    return plan


@router.get("/plan")
def current_plan() -> dict[str, Any]:
    plan = loop_repo.latest_doctor_plan(child_id())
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
    plan = loop_repo.latest_doctor_plan(child_id())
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
    for item in loop_repo.list_family_plan_items(child_id()):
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
    usage = query_usage_data(child_id(), today.isoformat(), today.isoformat())
    behavior = query_behavior_stats(child_id(), today.isoformat(), today.isoformat())
    plan, actions = _child_action_definitions(today)

    today_start = datetime.combine(today, time.min).astimezone().isoformat()
    done_today = {
        row["action_id"]
        for row in loop_repo.list_actions(child_id(), since=today_start)
        if row.get("action_id")
    }
    feelings_today = loop_repo.list_feelings(child_id(), since=today_start)

    arrangement = loop_repo.get_day_plan(child_id(), today.isoformat()) or {}
    order: list[str] = arrangement.get("order", [])
    deferred = set(arrangement.get("deferred", []))
    ranked = list(enumerate(actions))
    ranked.sort(
        key=lambda pair: (
            pair[1]["id"] in deferred,
            order.index(pair[1]["id"]) if pair[1]["id"] in order else len(order) + pair[0],
        )
    )

    return {
        "screen_min_today": usage.get("total_screen_min", 0) if usage.get("found") else 0,
        "break_count_today": behavior.get("break_count"),
        "stage_label": STAGE_LABEL[loop_repo.current_stage(child_id())],
        "has_doctor_plan": plan is not None,
        "actions": [
            {
                "id": action["id"],
                "text": action["text"],
                "origin": action["origin"],
                "done": action["id"] in done_today,
                "deferred": action["id"] in deferred,
            }
            for _index, action in ranked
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
        child_id(),
        action["plan_id"],
        action["family_plan_item_id"],
        action["id"],
        action["origin"],
        action["text"],
        payload.autonomy,
        today.isoformat(),
    )
    return {"ok": True, **result, "action_id": action["id"]}


class DayPlanIn(BaseModel):
    """儿童对今日任务的自主安排：只影响顺序与延后标记，不改变任务集合。"""

    order: list[str] = Field(default_factory=list, max_length=30)
    deferred: list[str] = Field(default_factory=list, max_length=30)


@router.post("/child/plan")
def arrange_child_day(payload: DayPlanIn) -> dict[str, Any]:
    today = _today()
    _plan, actions = _child_action_definitions(today)
    valid = {action["id"] for action in actions}
    unknown = [item for item in [*payload.order, *payload.deferred] if item not in valid]
    if unknown:
        raise HTTPException(status_code=422, detail="有的任务今天不在清单里，刷新后再试试")
    loop_repo.set_day_plan(
        child_id(),
        today.isoformat(),
        {"order": list(dict.fromkeys(payload.order)), "deferred": list(dict.fromkeys(payload.deferred))},
    )
    return child_today()


# ---------------------------------------------------------------- 儿童周回顾（阶段二起的观察节点）

REVIEW_QUESTIONS = [
    {
        "id": "clarity",
        "text": "这周看远处的东西，感觉清楚吗？",
        "options": [
            {"value": "clear", "label": "都挺清楚"},
            {"value": "sometimes_blurry", "label": "有时候有点模糊"},
            {"value": "blurry", "label": "经常看不清"},
        ],
    },
    {
        "id": "tired",
        "text": "这周眼睛累不累？",
        "options": [
            {"value": "rarely", "label": "几乎不累"},
            {"value": "sometimes", "label": "有时候累"},
            {"value": "often", "label": "经常觉得累"},
        ],
    },
]

REVIEW_OPTION_LABEL = {
    question["id"]: {option["value"]: option["label"] for option in question["options"]}
    for question in REVIEW_QUESTIONS
}


def _week_start() -> date:
    today = _today()
    return today - timedelta(days=today.weekday())


def _review_available() -> bool:
    """周回顾是阶段二「风险观察」引入的能力，常规预防阶段不打扰孩子。"""
    return loop_repo.current_stage(child_id()) != "prevention"


def _review_public(review: dict[str, Any] | None) -> dict[str, Any] | None:
    if review is None:
        return None
    answers = review["answers"]
    return {
        "week_start": review["week_start"],
        "created_at": review["created_at"],
        "answers": [
            {
                "id": question["id"],
                "text": question["text"],
                "value": answers.get(question["id"]),
                "label": REVIEW_OPTION_LABEL[question["id"]].get(answers.get(question["id"])),
            }
            for question in REVIEW_QUESTIONS
        ],
        "note": answers.get("note") or None,
    }


@router.get("/child/review")
def child_review() -> dict[str, Any]:
    week_start = _week_start().isoformat()
    review = loop_repo.get_child_review(child_id(), week_start)
    return {
        "available": _review_available(),
        "week_start": week_start,
        "done": review is not None,
        "review": _review_public(review),
        "questions": REVIEW_QUESTIONS,
        "history_count": len(loop_repo.list_child_reviews(child_id())),
    }


class ReviewIn(BaseModel):
    clarity: Literal["clear", "sometimes_blurry", "blurry"]
    tired: Literal["rarely", "sometimes", "often"]
    note: str | None = Field(default=None, max_length=120)


@router.post("/child/review", status_code=201)
def submit_child_review(payload: ReviewIn) -> dict[str, Any]:
    if not _review_available():
        raise HTTPException(status_code=409, detail="现在还不需要每周回顾")
    week_start = _week_start().isoformat()
    answers = {"clarity": payload.clarity, "tired": payload.tired, "note": (payload.note or "").strip() or None}
    created = loop_repo.add_child_review(child_id(), week_start, answers)
    return {"ok": True, "created": created, "review": _review_public(loop_repo.get_child_review(child_id(), week_start))}
