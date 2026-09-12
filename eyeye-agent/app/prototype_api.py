"""Persisted mock adapters for household, record review, rechecks and partners."""
from datetime import date, datetime, timedelta
import json
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from app.child_scope import child_id
from app.loop_api import Page, PageSize, _paginate, child_today, _child_action_definitions
from app.storage import db, loop_repo

router = APIRouter(prefix="/loop")


def now() -> str:
    return datetime.now().astimezone().isoformat()


class ChildIn(BaseModel):
    nickname: str = Field(min_length=1, max_length=40)
    age: int = Field(ge=1, le=18)
    relationship: str = Field(min_length=1, max_length=30)
    permissions: list[Literal["camera", "microphone", "identity", "clips"]] = Field(default_factory=list)
    bound: Literal[True] = True

    @field_validator("nickname", "relationship")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("内容不能为空")
        return value.strip()


@router.get("/children")
def children(page: Page = 1, page_size: PageSize = 6, query: str = "") -> dict:
    with db.connection() as conn:
        rows = conn.execute("""SELECT u.id, u.name AS nickname, p.age, p.relationship,
            p.permissions, p.bound FROM users u LEFT JOIN child_profiles p ON p.user_id=u.id
            WHERE u.audience='child' AND u.name LIKE ? ORDER BY u.id""", (f"%{query[:80]}%",)).fetchall()
    items = [{**dict(row), "permissions": json.loads(row["permissions"] or "[]"),
              "bound": bool(row["bound"]), "legacy": row["age"] is None} for row in rows]
    return _paginate(items, page, page_size, "children")


@router.post("/children", status_code=201)
def create_child(payload: ChildIn) -> dict:
    with db.connection() as conn:
        cursor = conn.execute("INSERT INTO users(name,audience,created_at) VALUES (?,'child',?)", (payload.nickname, now()))
        identifier = cursor.lastrowid
        conn.execute("INSERT INTO child_profiles VALUES (?,?,?,?,1)",
                     (identifier, payload.age, payload.relationship, json.dumps(payload.permissions)))
        conn.commit()
    return {"id": identifier, **payload.model_dump(), "legacy": False}


@router.patch("/children/{identifier}")
def update_child(identifier: int, payload: ChildIn) -> dict:
    with db.connection() as conn:
        cursor = conn.execute("UPDATE users SET name=? WHERE id=? AND audience='child'", (payload.nickname, identifier))
        if not cursor.rowcount:
            raise HTTPException(404, "儿童档案不存在")
        conn.execute("""INSERT INTO child_profiles VALUES (?,?,?,?,1)
            ON CONFLICT(user_id) DO UPDATE SET age=excluded.age, relationship=excluded.relationship,
            permissions=excluded.permissions, bound=1""",
                     (identifier, payload.age, payload.relationship, json.dumps(payload.permissions)))
        conn.commit()
    return {"id": identifier, **payload.model_dump(), "legacy": False}


class MemberIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    role: Literal["caregiver", "viewer"] = "caregiver"

    @field_validator("name")
    @classmethod
    def nonblank(cls, value: str) -> str:
        return ChildIn.nonblank(value)


@router.get("/family-members")
def members(page: Page = 1, page_size: PageSize = 4) -> dict:
    with db.connection() as conn:
        rows = conn.execute("SELECT * FROM family_members WHERE user_id=? ORDER BY id DESC", (child_id(),)).fetchall()
    return _paginate([dict(row) for row in rows], page, page_size, "members")


@router.post("/family-members", status_code=201)
def invite_member(payload: MemberIn) -> dict:
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        duplicate = conn.execute("SELECT id FROM family_members WHERE user_id=? AND name=? AND status!='revoked'", (child_id(), payload.name)).fetchone()
        if duplicate:
            raise HTTPException(409, "这个家人已有有效邀请或协作记录")
        cursor = conn.execute("INSERT INTO family_members(user_id,name,role,status,created_at) VALUES (?,?,?,'invited',?)", (child_id(), payload.name, payload.role, now()))
        conn.commit()
    return {"id": cursor.lastrowid, "status": "invited", "source": "family_mock"}


class MemberDecision(BaseModel):
    decision: Literal["accept", "revoke"]


@router.post("/family-members/{identifier}/decision")
def decide_member(identifier: int, payload: MemberDecision) -> dict:
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM family_members WHERE id=? AND user_id=?", (identifier, child_id())).fetchone()
        if row is None:
            raise HTTPException(404, "协作记录不存在")
        target = "active" if payload.decision == "accept" else "revoked"
        if payload.decision == "accept" and row["status"] == "revoked":
            raise HTTPException(409, "邀请已撤回，请重新邀请")
        conn.execute("UPDATE family_members SET status=? WHERE id=?", (target, identifier))
        conn.commit()
    return {"ok": True, "status": target}


class RecordEdit(BaseModel):
    record_date: date
    hospital: str = Field(min_length=1, max_length=100)
    va_right: str = Field(min_length=1, max_length=30)
    va_left: str = Field(min_length=1, max_length=30)
    se_right: str = Field(min_length=1, max_length=30)
    se_left: str = Field(min_length=1, max_length=30)
    axial_right: str = Field(min_length=1, max_length=30)
    axial_left: str = Field(min_length=1, max_length=30)
    note: str = Field(default="", max_length=1000)
    confirm: bool = False

    @field_validator("hospital", "va_right", "va_left", "se_right", "se_left", "axial_right", "axial_left")
    @classmethod
    def nonblank(cls, value: str) -> str:
        return ChildIn.nonblank(value)

    @field_validator("record_date")
    @classmethod
    def not_future(cls, value: date) -> date:
        if value > date.today():
            raise ValueError("检查日期不能晚于今天")
        return value


@router.patch("/records/{identifier}")
def edit_record(identifier: int, payload: RecordEdit) -> dict:
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM medical_records WHERE id=? AND user_id=?", (identifier, child_id())).fetchone()
        if row is None:
            raise HTTPException(404, "检查记录不存在")
        if row["record_type"] != "uploaded":
            raise HTTPException(409, "医院检查原文只读，请新增补充资料")
        original = json.loads(row["data"])
        data = {**original, **payload.model_dump(mode="json", exclude={"record_date", "confirm"})}
        data["original_snapshot"] = original.get("original_snapshot") or {"record_date": row["record_date"], **original}
        data["review_status"] = "已核对" if payload.confirm else "待家长核对"
        data["reviewed_at"] = now() if payload.confirm else None
        data["updated_at"] = now()
        conn.execute("UPDATE medical_records SET record_date=?,data=? WHERE id=?", (payload.record_date.isoformat(), json.dumps(data, ensure_ascii=False), identifier))
        conn.commit()
    return {"record": loop_repo.get_medical_record(child_id(), identifier)}


@router.get("/timeline")
def timeline(page: Page = 1, page_size: PageSize = 8, kind: str = "all") -> dict:
    events = []
    with db.connection() as conn:
        sources = [
            ("record", "SELECT id,created_at AS at,record_date AS title,data AS detail FROM medical_records WHERE user_id=?"),
            ("plan", "SELECT id,created_at AS at,doctor_record AS title,stage AS detail FROM doctor_plans WHERE user_id=?"),
            ("action", "SELECT id,completed_at AS at,action_text AS title,autonomy AS detail FROM action_log WHERE user_id=?"),
            ("feeling", "SELECT id,felt_at AS at,feeling AS title,source AS detail FROM feelings_log WHERE user_id=?"),
            ("recheck", "SELECT id,attended_at AS at,status AS title,package_id AS detail FROM rechecks WHERE user_id=?"),
            ("concern", "SELECT t.id,t.happened_at AS at,c.title AS title,t.content AS detail FROM concern_timeline t JOIN concerns c ON c.id=t.concern_id WHERE c.user_id=?"),
        ]
        for category, sql in sources:
            if kind not in {"all", category}:
                continue
            for row in conn.execute(sql, (child_id(),)).fetchall():
                item = {**dict(row), "kind": category}
                if category == "record":
                    data = json.loads(item["detail"])
                    item["detail"] = f"{data.get('hospital', '检查资料')} · {data.get('review_status', '医院演示记录')}"
                    item["at"] = data.get("updated_at") or item["at"]
                events.append(item)
    events.sort(key=lambda item: (item["at"], item["id"]), reverse=True)
    return _paginate(events, page, page_size, "events")


@router.post("/appointments/{identifier}/attend", status_code=201)
def attend(identifier: int, payload: RecordEdit) -> dict:
    if not payload.confirm:
        raise HTTPException(422, "请核对本次演示检查结果并确认共享")
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        appointment = conn.execute("SELECT * FROM appointments WHERE id=? AND user_id=?", (identifier, child_id())).fetchone()
        if appointment is None:
            raise HTTPException(404, "预约不存在")
        previous = conn.execute("SELECT * FROM rechecks WHERE appointment_id=? AND user_id=?", (identifier, child_id())).fetchone()
        if previous:
            return {"recheck": dict(previous), "created": False}
        if appointment["status"] != "booked":
            raise HTTPException(409, "只有有效预约可以模拟到诊")
        stamp = now()
        data = payload.model_dump(mode="json", exclude={"record_date", "confirm"})
        data.update({"review_status": "已核对", "note": f"演示复查结果；{payload.note}"})
        record_id = conn.execute("INSERT INTO medical_records(user_id,record_date,record_type,source,data,created_at) VALUES (?,?,'exam','hospital_mock',?,?)",
                                 (child_id(), payload.record_date.isoformat(), json.dumps(data, ensure_ascii=False), stamp)).lastrowid
        summary = {
            "consultation": {"question": f"演示到诊 / 复查 #{identifier}，请核对检查结果并更新家庭计划。", "shared_sections": ["medical_records"], "consent_confirmed": True},
            "period": {"start_date": payload.record_date.isoformat(), "end_date": payload.record_date.isoformat()},
            "coverage": {"covered_min": 0, "covered_days": 0, "coverage_rate": 0, "note": "本次仅共享家长确认的模拟复查结果；未共享其他行为数据。"},
            "concern": None, "behavior": {}, "outdoor_min": 0, "outdoor_source": None,
            "confirmed_events": [], "check_prompts": [], "feelings": [], "autonomy": {},
            "medical_records": [{"id": record_id, "record_date": payload.record_date.isoformat(), "source": "hospital_mock", "data": data}],
            "recheck": {"appointment_id": identifier, "previous_package_id": appointment["package_id"]},
        }
        package_id = conn.execute("INSERT INTO visit_packages(user_id,created_at,summary,status) VALUES (?,?,?,'ready')", (child_id(), stamp, json.dumps(summary, ensure_ascii=False))).lastrowid
        recheck_id = conn.execute("INSERT INTO rechecks(user_id,appointment_id,package_id,record_id,attended_at,status) VALUES (?,?,?,?,?,'waiting')", (child_id(), identifier, package_id, record_id, stamp)).lastrowid
        conn.commit()
        result = conn.execute("SELECT * FROM rechecks WHERE id=?", (recheck_id,)).fetchone()
    return {"recheck": dict(result), "created": True}


def _sync_partner(conn) -> dict | None:
    stamp = now()
    # A day's action or a replaced plan must never be completed by an old reminder.
    available = {action["id"]: action for action in child_today()["actions"]}
    row = conn.execute("SELECT * FROM partner_sessions WHERE user_id=? ORDER BY id DESC LIMIT 1", (child_id(),)).fetchone()
    if row is None:
        return None
    item = dict(row)
    state = item["state"]
    if state in {"offered", "snoozed", "active"}:
        action = available.get(item["action_id"])
        if item["action_date"] != date.today().isoformat() or action is None:
            state = "cancelled"
        elif action["done"]:
            state = "completed"
        elif state == "snoozed" and datetime.fromisoformat(item["due_at"]) <= datetime.fromisoformat(stamp):
            state = "offered"
        if state != item["state"]:
            conn.execute("UPDATE partner_sessions SET state=?,due_at=NULL,updated_at=? WHERE id=?", (state, stamp, item["id"]))
            item.update(state=state, due_at=None, updated_at=stamp)
    return item


@router.get("/child/partner")
def partner() -> dict:
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        session = _sync_partner(conn)
        conn.commit()
    return {"session": session, "server_now": now()}


class PartnerIn(BaseModel):
    action_id: str = Field(min_length=3, max_length=120)
    reminder: Literal["light", "voice", "watch"] = "light"


@router.post("/child/partner", status_code=201)
def invite_partner(payload: PartnerIn) -> dict:
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        current = _sync_partner(conn)
        if current and current["state"] in {"offered", "snoozed", "active"}:
            raise HTTPException(409, "还有一个邀请未结束，请先完成或退出")
        action = next((a for a in child_today()["actions"] if a["id"] == payload.action_id and not a["done"]), None)
        if action is None:
            raise HTTPException(409, "这项行动已完成或不再适用，请刷新今日行动")
        stamp = now()
        identifier = conn.execute("""INSERT INTO partner_sessions
            (user_id,action_id,action_text,action_date,reminder,state,created_at,updated_at)
            VALUES (?,?,?,?,?,'offered',?,?)""", (child_id(), payload.action_id, action["text"], date.today().isoformat(), payload.reminder, stamp, stamp)).lastrowid
        conn.commit()
    return {"id": identifier}


class PartnerDecision(BaseModel):
    decision: Literal["accept", "snooze", "resume", "complete", "cancel"]


@router.post("/child/partner/{identifier}/decision")
def decide_partner(identifier: int, payload: PartnerDecision) -> dict:
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        session = _sync_partner(conn)
        if session is None or session["id"] != identifier:
            raise HTTPException(404, "邀请不存在或已过期")
        state, decision = session["state"], payload.decision
        if (state, decision) in {("completed", "complete"), ("cancelled", "cancel")}:
            conn.commit()
            return {"session": session, "created": False}
        allowed = {"accept": {"offered"}, "snooze": {"offered"}, "resume": {"snoozed"}, "complete": {"active"}, "cancel": {"offered", "snoozed", "active"}}
        if state not in allowed[decision]:
            conn.commit()  # Persist expiry/plan replacement even for a stale command.
            raise HTTPException(409, "邀请状态已变化，请刷新后再操作")
        target = {"accept": "active", "snooze": "snoozed", "resume": "offered", "complete": "completed", "cancel": "cancelled"}[decision]
        due = (datetime.now().astimezone() + timedelta(minutes=5)).isoformat() if decision == "snooze" else None
        stamp = now()
        if decision == "complete":
            action = next(a for a in _child_action_definitions(date.today())[1] if a["id"] == session["action_id"])
            conn.execute("""INSERT OR IGNORE INTO action_log
                (user_id,plan_id,family_plan_item_id,action_id,origin,action_text,completed_at,completion_date,autonomy)
                VALUES (?,?,?,?,?,?,?,?,?)""", (child_id(), action["plan_id"], action["family_plan_item_id"], action["id"], action["origin"], action["text"], stamp, date.today().isoformat(), "negotiated" if session["negotiated"] else "invited"))
        conn.execute("UPDATE partner_sessions SET state=?,due_at=?,negotiated=?,updated_at=? WHERE id=?", (target, due, int(bool(session["negotiated"]) or decision == "snooze"), stamp, identifier))
        conn.commit()
        result = conn.execute("SELECT * FROM partner_sessions WHERE id=?", (identifier,)).fetchone()
    return {"session": dict(result)}
