"""Seed the full main-loop demo: 行为数据 + 摄像头行为 + 手表户外/感受 +
医院检查记录 + 候选事件 + 关注事项。

在 seed_mock_data.py（屏幕会话）的基础上补齐主闭环所需的其余数据源，
让三端页面在没有真实采集的机器上也能完整走通：
儿童数据 → 家长确认 → 规则提示 → 就诊资料包 → 医生计划 → 回流。

所有 mock 数据的 source 都带 mock 标识，界面据此标注「演示数据」。
"""

from __future__ import annotations

import random
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app import config  # noqa: E402
from app.core import detect  # noqa: E402
from app.datasources.base import EyeUsageEvent  # noqa: E402
from app.datasources.hospital_adapter import get_adapter as hospital  # noqa: E402
from app.datasources.mock_source import MockSource  # noqa: E402
from app.datasources.watch_adapter import get_adapter as watch  # noqa: E402
from app.storage import db, loop_repo, repository  # noqa: E402

USER_ID = 1
DAYS = 30
DEMO_DATA_DIR = PROJECT_ROOT / "data" / "demo"
DEMO_DATABASE_PATH = DEMO_DATA_DIR / "eyeye-demo.sqlite3"
DEMO_CAMERA_SOURCE = "camera_mock"


def configure_demo_storage() -> None:
    """Keep generated fixtures physically and logically separate from live data."""
    config.DATA_DIR = DEMO_DATA_DIR
    config.DATABASE_PATH = DEMO_DATABASE_PATH
    config.CAMERA_SOURCE = DEMO_CAMERA_SOURCE


def seed_screen_sessions(start: date, end: date) -> None:
    since = datetime.combine(start, time.min).astimezone()
    source = MockSource()
    events = source.collect(since)
    repository.replace_events(USER_ID, source.name, start, end, events)
    repository.rebuild_daily_summaries(USER_ID, start, end)


def seed_camera_minutes(start: date, end: date) -> None:
    """按屏幕会话生成分钟级摄像头行为（真实链路来自 camera_source）。"""
    rng = random.Random(7)
    events: list[EyeUsageEvent] = []
    sessions = repository.query_events(
        USER_ID, start, end, source="mock", event_type="screen_session"
    )
    for session in sessions:
        started = datetime.fromisoformat(session["started_at"])
        ended = datetime.fromisoformat(session["ended_at"])
        cursor = started
        while cursor + timedelta(minutes=1) <= ended:
            # 八成分钟有有效人脸；两成模拟遮挡/离开（覆盖损失）
            presence = rng.uniform(0.7, 1.0) if rng.random() < 0.8 else rng.uniform(0.0, 0.4)
            blink = rng.randint(10, 20)
            # 造一个演示用的"下午写作业时眨眼偏多"的模式
            if cursor.hour >= 15 and rng.random() < 0.3:
                blink = rng.randint(26, 34)
            events.append(
                EyeUsageEvent(
                    source=DEMO_CAMERA_SOURCE,
                    event_type="camera_minute",
                    started_at=cursor,
                    ended_at=cursor + timedelta(minutes=1),
                    meta={
                        "presence_ratio": round(presence, 2),
                        "blink_count": blink,
                        "avg_distance_cm": round(rng.uniform(28, 42), 1),
                        "min_distance_cm": round(rng.uniform(22, 30), 1),
                    },
                )
            )
            cursor += timedelta(minutes=1)
        # 会话内插一两次离屏休息
        if (ended - started) > timedelta(minutes=40) and rng.random() < 0.7:
            break_at = started + (ended - started) / 2
            events.append(
                EyeUsageEvent(
                    source=DEMO_CAMERA_SOURCE,
                    event_type="screen_break",
                    started_at=break_at,
                    ended_at=break_at + timedelta(seconds=rng.randint(40, 200)),
                    meta={"duration_s": rng.randint(40, 200)},
                )
            )
    repository.replace_events(USER_ID, DEMO_CAMERA_SOURCE, start, end, events)


def seed_watch(start: date, end: date) -> None:
    adapter = watch()
    outdoor = adapter.collect_outdoor(start, end)
    repository.replace_events(USER_ID, adapter.name, start, end, outdoor)
    with db.connection() as database:
        database.execute(
            "DELETE FROM feelings_log WHERE user_id = ? AND source = ?",
            (USER_ID, adapter.name),
        )
        database.commit()
    for item in adapter.collect_feelings(start, end):
        loop_repo.add_feeling(USER_ID, item["feeling"], adapter.name, felt_at=item["felt_at"])


def seed_hospital() -> None:
    adapter = hospital()
    with db.connection() as database:
        database.execute(
            "DELETE FROM medical_records WHERE user_id = ? AND source = ?",
            (USER_ID, adapter.name),
        )
        database.commit()
    for record in adapter.fetch_records(USER_ID):
        loop_repo.add_medical_record(
            USER_ID,
            record["record_date"],
            record["record_type"],
            adapter.name,
            record["data"],
        )


def seed_candidate_events() -> None:
    """铺一条历史已确认事件，再由真实检测器产出待确认候选。

    待确认候选不再手工编造：detect.scan 扫描上面铺好的摄像头分钟数据
    （其中演示了「下午写作业眨眼偏多」的模式），与生产走同一条路径。
    历史已确认事件保留手工铺设（窗口放在检测窗之外），用于家长确认
    新候选后满足 R001 的 min_confirmed_events=2 演示链路。
    """
    with db.connection() as database:
        database.execute("DELETE FROM candidate_events WHERE user_id = ?", (USER_ID,))
        database.commit()
    today = date.today()
    loop_repo.add_candidate_event(
        USER_ID,
        kind="frequent_blink",
        window_start=(today - timedelta(days=13)).isoformat(),
        window_end=(today - timedelta(days=11)).isoformat(),
        observed_days=3,
        covered_min=210,
        summary="连续 3 个有效观察日下午时段眨眼频率高于本人基线",
        status="confirmed",
    )
    created = detect.scan(USER_ID, source=DEMO_CAMERA_SOURCE)
    if not created:
        print("  warning: detect.scan produced no pending candidate from seeded data")


def seed_family_plan() -> None:
    with db.connection() as database:
        database.execute("DELETE FROM family_plan_items WHERE user_id = ?", (USER_ID,))
        database.commit()
    loop_repo.create_family_plan_item(USER_ID, "放学后出门活动 30 分钟", "daily")
    loop_repo.create_family_plan_item(USER_ID, "全家去公园远眺", "weekend")


def seed_concern() -> None:
    with db.connection() as database:
        database.execute("DELETE FROM action_log WHERE user_id = ?", (USER_ID,))
        database.execute("DELETE FROM doctor_plans WHERE user_id = ?", (USER_ID,))
        database.execute("DELETE FROM visit_packages WHERE user_id = ?", (USER_ID,))
        database.execute("DELETE FROM check_prompts WHERE user_id = ?", (USER_ID,))
        database.execute("DELETE FROM concern_timeline", ())
        database.execute("DELETE FROM concerns WHERE user_id = ?", (USER_ID,))
        database.commit()
    concern = loop_repo.create_concern(
        USER_ID,
        title="最近写作业时总是眨眼",
        description="家长发现孩子下午写作业时眨眼比以前频繁，想持续观察一段时间。",
        origin="parent",
    )
    loop_repo.append_concern_timeline(
        concern["id"], "observation", "系统记录：下午时段眨眼频率高于本人基线（已被家长确认）"
    )


def main() -> None:
    configure_demo_storage()
    end = date.today()
    start = end - timedelta(days=DAYS - 1)
    repository.initialize_database()
    repository.upsert_user(USER_ID, "小明（演示）", "child")
    seed_screen_sessions(start, end)
    seed_camera_minutes(start, end)
    seed_watch(start, end)
    seed_hospital()
    seed_candidate_events()
    seed_family_plan()
    seed_concern()
    print("Seeded main-loop demo data:")
    print(f"  database: {DEMO_DATABASE_PATH}")
    print(f"  screen sessions + camera minutes over {DAYS} days")
    print(f"  outdoor(watch_mock): {len(repository.query_events(USER_ID, start, end, source='watch_mock'))} events")
    print(f"  medical records: {len(loop_repo.list_medical_records(USER_ID))}")
    print(f"  candidate events: {len(loop_repo.list_candidate_events(USER_ID))}")
    print(f"  concerns: {len(loop_repo.list_concerns(USER_ID))}")


if __name__ == "__main__":
    main()
