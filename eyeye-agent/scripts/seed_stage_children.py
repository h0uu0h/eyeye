"""Add three independent care-stage fixtures without resetting existing children.

Run: ./.venv/bin/python scripts/seed_stage_children.py
Defaults to data/demo/eyeye-demo.sqlite3. Re-running preserves seeded children,
including subsequent debugging edits. All clinical values are fictional fixtures.
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import date, datetime, time, timedelta
import json
from pathlib import Path
import random
import sys

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app import config
from app.core import detect
from app.storage import db

FIXTURE = "care-stage-children-v1"
CHILDREN = [
    dict(name="小晴（常规预防·虚拟）", age=7, stage="prevention", screen=60,
         distance=38, outdoor=120, review=180, feeling="fine",
         exams=[("5.0", "5.0", "+1.50D", "+1.50D", "22.50mm", "22.52mm"),
                ("5.0", "5.0", "+1.50D", "+1.25D", "22.53mm", "22.56mm"),
                ("5.0", "5.0", "+1.25D", "+1.25D", "22.57mm", "22.60mm")],
         record="【虚拟调试】模拟检查尚未近视，确认常规预防阶段；保持日常休息与户外活动，定期保存检查记录。",
         parent=["每天和孩子安排户外活动", "记录日常用眼，按计划保存检查资料"],
         child=["写完一小段作业后，起来看看远处", "和家人一起出门活动"],
         family="晚饭后全家去散步", question="【虚拟调试】想了解日常护眼习惯与检查建档。"),
    dict(name="小橙（风险观察·虚拟）", age=9, stage="risk_watch", screen=135,
         distance=28, outdoor=45, review=30, feeling="tired",
         exams=[("5.0", "5.0", "+0.75D", "+0.75D", "23.05mm", "23.08mm"),
                ("5.0", "5.0", "+0.50D", "+0.50D", "23.14mm", "23.17mm"),
                ("5.0", "5.0", "+0.25D", "+0.25D", "23.24mm", "23.27mm")],
         record="【虚拟调试】模拟检查显示远视储备变化，确认风险观察阶段；记录近距离用眼及频繁眨眼的具体场景，结合检查继续跟进。",
         parent=["补充频繁眨眼发生的时间、场景和孩子感受", "减少连续近距离用眼，安排户外活动", "复查前核对最近三次检查资料"],
         child=["读完一段后，抬头看看窗外", "眼睛累了就告诉家人"],
         family="放学后一起到楼下活动", question="【虚拟调试】最近写作业时眨眼较多，想请医生结合检查记录确认下一步。",
         concern="写作业时眨眼增多（虚拟）", problem="frequent_blink"),
    dict(name="小宇（近视防控·虚拟）", age=11, stage="myopia_control", screen=90,
         distance=34, outdoor=95, review=14, feeling="dry",
         exams=[("4.7", "4.8", "-1.25D", "-1.00D", "24.10mm", "24.00mm"),
                ("4.6", "4.7", "-1.50D", "-1.25D", "24.18mm", "24.08mm"),
                ("4.6", "4.7", "-1.50D", "-1.25D", "24.22mm", "24.12mm")],
         record="【虚拟调试】模拟已确诊近视，确认近视防控阶段；按既定医生方案执行，记录配镜体验、日常休息和不适，复查时对照历次检查。",
         parent=["协助孩子落实既定医生方案并记录执行体验", "整理配镜后不适的时间与场景", "复查时携带历次检查资料"],
         child=["按医生和家人约定使用眼镜", "眼睛不舒服时先休息并告诉家人"],
         family="每天一起完成户外活动", question="【虚拟调试】执行防控方案时偶尔感觉眼干，希望复查时一起评估。",
         concern="方案执行时偶尔眼干（虚拟）", problem="discomfort"),
]


def encode(value):
    return json.dumps(value, ensure_ascii=False)


def stamp(day, hour=9, minute=0):
    return datetime.combine(day, time(hour, minute)).astimezone()


def insert(conn, table, **values):
    # Table and column names are internal constants, never user input.
    columns = ",".join(values)
    marks = ",".join("?" for _ in values)
    return conn.execute(f"INSERT INTO {table} ({columns}) VALUES ({marks})", tuple(values.values())).lastrowid


def seed_child(conn, child, today, ordinal):
    existing = conn.execute("""SELECT DISTINCT user_id FROM medical_records
        WHERE source='hospital_mock' AND json_extract(data,'$.fixture')=?
        AND json_extract(data,'$.fixture_stage')=?""", (FIXTURE, child["stage"])).fetchall()
    if existing:
        if len(existing) != 1:
            raise RuntimeError(f"Duplicate fixture owners for {child['stage']}")
        return {"id": existing[0][0], "stage": child["stage"], "status": "preserved"}
    if conn.execute("SELECT 1 FROM users WHERE name=?", (child["name"],)).fetchone():
        raise RuntimeError(f"Name already in use outside this fixture: {child['name']}")

    now = datetime.now().astimezone()
    created = stamp(today - timedelta(days=30)).isoformat()
    uid = insert(conn, "users", name=child["name"], audience="child", created_at=created)
    insert(conn, "child_profiles", user_id=uid, age=child["age"], relationship="妈妈（虚拟）",
           permissions="[]", bound=1)
    rng = random.Random(910 + ordinal)
    for offset in range(29, -1, -1):
        day = today - timedelta(days=offset)
        durations = []
        apps = Counter()
        for session in range(3):
            start = stamp(day, 9 + session, 30)
            duration = child["screen"] // 3 + rng.randint(-4, 4)
            end = min(start + timedelta(minutes=duration), now)
            duration = int((end - start).total_seconds() // 60)
            if duration <= 0:
                continue
            end = start + timedelta(minutes=duration)
            app = ("学习阅读（虚拟）", "课后练习（虚拟）", "绘画益智（虚拟）")[session]
            insert(conn, "eye_usage_events", user_id=uid, source="mock", event_type="screen_session",
                   started_at=start.isoformat(), ended_at=end.isoformat(), app_name=app, meta=encode({"fixture": FIXTURE}))
            durations.append(duration)
            apps[app] += duration
            for minute in range(duration):
                cursor = start + timedelta(minutes=minute)
                blink = rng.randint(13, 18)
                if child["stage"] == "risk_watch" and offset <= 5 and session == 2 and minute < 22:
                    blink = rng.randint(29, 34)
                meta = {"fixture": FIXTURE, "presence_ratio": 0.92 if minute % 9 else 0.2,
                        "blink_count": blink, "avg_distance_cm": round(child["distance"] + rng.uniform(-2, 2), 1),
                        "min_distance_cm": child["distance"] - 5}
                insert(conn, "eye_usage_events", user_id=uid, source="camera_mock", event_type="camera_minute",
                       started_at=cursor.isoformat(), ended_at=(cursor + timedelta(minutes=1)).isoformat(), meta=encode(meta))
            if end + timedelta(minutes=3) <= now:
                insert(conn, "eye_usage_events", user_id=uid, source="camera_mock", event_type="screen_break",
                       started_at=end.isoformat(), ended_at=(end + timedelta(minutes=3)).isoformat(),
                       meta=encode({"duration_s": 180, "fixture": FIXTURE}))
        if durations:
            insert(conn, "daily_summary", user_id=uid, date=day.isoformat(), total_screen_min=sum(durations),
                   longest_session_min=max(durations), session_count=len(durations), top_apps=encode(dict(apps)))
        outdoor_start = stamp(day, 6)
        outdoor_end = min(outdoor_start + timedelta(minutes=child["outdoor"] + rng.randint(-10, 10)), now)
        if outdoor_end > outdoor_start:
            insert(conn, "eye_usage_events", user_id=uid, source="watch_mock", event_type="outdoor_session",
                   started_at=outdoor_start.isoformat(), ended_at=outdoor_end.isoformat(),
                   meta=encode({"minutes": int((outdoor_end - outdoor_start).total_seconds() / 60), "fixture": FIXTURE}))
        felt = stamp(day, 12, 45)
        if offset < 14 and felt <= now:
            insert(conn, "feelings_log", user_id=uid, felt_at=felt.isoformat(),
                   feeling=child["feeling"] if offset % 3 == 0 else "fine", source="watch_mock")

    records = []
    for ago, values in zip((180, 90, 8), child["exams"], strict=True):
        day = today - timedelta(days=ago)
        data = dict(zip(("va_right", "va_left", "se_right", "se_left", "axial_right", "axial_left"), values, strict=True))
        data.update(hospital="虚拟儿童眼科（调试专用）", note="虚构检查值，仅用于界面与流程调试；视力字段为裸眼视力。",
                    review_status="已核对", fixture=FIXTURE, fixture_stage=child["stage"])
        rid = insert(conn, "medical_records", user_id=uid, record_date=day.isoformat(), record_type="exam",
                     source="hospital_mock", data=encode(data), created_at=stamp(day).isoformat())
        records.append(dict(id=rid, user_id=uid, record_date=day.isoformat(), record_type="exam", source="hospital_mock", data=data))

    plan_day = today - timedelta(days=7)
    summary = {
        "fixture": FIXTURE, "consultation": {"question": child["question"], "shared_sections": ["medical_records"], "consent_confirmed": True},
        "period": {"start_date": (today - timedelta(days=180)).isoformat(), "end_date": (today - timedelta(days=8)).isoformat()},
        "coverage": {"covered_min": 0, "covered_days": 0, "coverage_rate": 0, "note": "虚拟咨询仅包含模拟检查资料。"},
        "concern": None, "behavior": {}, "outdoor_min": 0, "outdoor_source": None,
        "confirmed_events": [], "check_prompts": [], "feelings": [], "autonomy": {}, "medical_records": records,
    }
    package_id = insert(conn, "visit_packages", user_id=uid, created_at=stamp(plan_day, 8).isoformat(), summary=encode(summary), status="replied")
    review_at = (today + timedelta(days=child["review"])).isoformat()
    plan_id = insert(conn, "doctor_plans", user_id=uid, package_id=package_id, created_at=stamp(plan_day).isoformat(),
                     stage=child["stage"], doctor_record=child["record"], parent_actions=encode([{"text": t} for t in child["parent"]]),
                     child_actions=encode([{"text": t} for t in child["child"]]), review_at=review_at)
    family_id = insert(conn, "family_plan_items", user_id=uid, title=child["family"], cadence="daily", active=1, created_at=stamp(plan_day).isoformat())
    insert(conn, "family_plan_items", user_id=uid, title="周末和家人一起去公园", cadence="weekend", active=1, created_at=stamp(plan_day).isoformat())
    for ago in range(6, -1, -1):
        day = today - timedelta(days=ago)
        if stamp(day, 12, 30) <= now:
            insert(conn, "action_log", user_id=uid, plan_id=plan_id, family_plan_item_id=None,
                   action_id=f"doctor:{plan_id}:0", origin="doctor", action_text=child["child"][0],
                   completed_at=stamp(day, 12, 30).isoformat(), completion_date=day.isoformat(),
                   autonomy="self" if child["stage"] == "prevention" or ago % 3 == 0 else "invited")
        if ago and (child["stage"] != "risk_watch" or ago % 2 == 0):
            insert(conn, "action_log", user_id=uid, plan_id=None, family_plan_item_id=family_id,
                   action_id=f"family:{family_id}", origin="family", action_text=child["family"],
                   completed_at=stamp(day, 18, 30).isoformat(), completion_date=day.isoformat(), autonomy="negotiated")

    if child.get("concern"):
        # The running desktop may predate optional observation-topic columns.
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(concerns)")}
        observation = {key: value for key, value in
                       {"problem_id": child["problem"], "observation_enabled": 0}.items() if key in columns}
        concern_id = insert(conn, "concerns", user_id=uid, title=child["concern"], description=child["question"],
                            origin="parent", status="professional", created_at=stamp(today - timedelta(days=5)).isoformat(),
                            **observation)
        for ago, kind, content in [(5, "created", "【虚拟调试】家长记录具体场景与孩子感受。"),
                                   (2, "observation", child["question"]), (1, "package", "【虚拟调试】已整理资料，等待模拟医生回复。")]:
            insert(conn, "concern_timeline", concern_id=concern_id, happened_at=stamp(today - timedelta(days=ago)).isoformat(), kind=kind, content=content)
        pending_summary = {**summary, "consultation": {"question": child["question"], "shared_sections": ["medical_records", "concern"], "consent_confirmed": True},
                           "concern": {"title": child["concern"], "description": child["question"]}}
        pending_id = insert(conn, "visit_packages", user_id=uid, concern_id=concern_id,
                            created_at=stamp(today - timedelta(days=1)).isoformat(), summary=encode(pending_summary), status="ready")
        insert(conn, "appointments", user_id=uid, package_id=pending_id, doctor_name="林医生（虚拟）",
               starts_at=stamp(today + timedelta(days=child["review"]), 9 + ordinal).isoformat(), status="booked", created_at=now.isoformat())
    return {"id": uid, "name": child["name"], "stage": child["stage"], "status": "created"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=PROJECT_ROOT / "data/demo/eyeye-demo.sqlite3")
    args = parser.parse_args()
    target = args.database.expanduser().resolve()
    if target == config.DEFAULT_DATABASE_PATH.resolve():
        parser.error("Use an isolated demo database; the live collection database is not a fixture target.")
    config.DATABASE_PATH, config.DATA_DIR, config.CAMERA_SOURCE = target, target.parent, "camera_mock"
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        db.initialize()
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            results = [seed_child(conn, child, date.today(), i) for i, child in enumerate(CHILDREN)]
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    # Candidate observations follow the existing detector, using mock minutes.
    for result in results:
        if result["status"] == "created":
            detect.scan(result["id"], source="camera_mock")
    print(encode({"database": str(target), "children": results}))


if __name__ == "__main__":
    main()
