from __future__ import annotations

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta
from pathlib import Path

from app import config
from app.core import detect
from app.datasources.base import EyeUsageEvent
from app.storage import db, loop_repo, repository
from scripts import seed_loop_demo


class TemporaryDatabaseTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self._previous = (config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE)
        config.DATA_DIR = Path(self._temp.name)
        config.DATABASE_PATH = config.DATA_DIR / "test.sqlite3"
        config.CAMERA_SOURCE = "camera"
        repository.initialize_database()
        repository.upsert_user(1, "测试儿童", "child")

    def tearDown(self) -> None:
        config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE = self._previous
        self._temp.cleanup()

    @staticmethod
    def _camera_event(source: str, started_at: datetime, blink_count: int) -> EyeUsageEvent:
        return EyeUsageEvent(
            source=source,
            event_type="camera_minute",
            started_at=started_at,
            ended_at=started_at + timedelta(minutes=1),
            meta={"presence_ratio": 0.9, "blink_count": blink_count},
        )


class CandidateIntegrityTests(TemporaryDatabaseTestCase):
    def test_parallel_scans_create_one_candidate_window(self) -> None:
        end = date.today()
        start = end - timedelta(days=6)
        events: list[EyeUsageEvent] = []
        for offset in range(7):
            cursor = datetime.combine(start + timedelta(days=offset), time(15)).astimezone()
            for minute in range(35):
                events.append(
                    self._camera_event("camera", cursor + timedelta(minutes=minute), 30 if minute < 15 else 10)
                )
        repository.replace_events(1, "camera", start, end, events)

        with ThreadPoolExecutor(max_workers=16) as pool:
            results = list(pool.map(lambda _: detect.scan(1), range(32)))

        self.assertEqual(sum(bool(result) for result in results), 1)
        self.assertEqual(len(loop_repo.list_candidate_events(1)), 1)

    def test_initialization_deduplicates_legacy_candidate_windows(self) -> None:
        with db.connection() as database:
            database.execute("DROP INDEX idx_candidate_events_unique_window")
            for status in ("pending", "confirmed", "pending"):
                database.execute(
                    """
                    INSERT INTO candidate_events
                        (user_id, kind, window_start, window_end, observed_days,
                         covered_min, summary, status, created_at)
                    VALUES (1, 'frequent_blink', '2026-01-01', '2026-01-07',
                            3, 120, '重复窗口', ?, '2026-01-08T00:00:00+08:00')
                    """,
                    (status,),
                )
            database.commit()

        repository.initialize_database()

        events = loop_repo.list_candidate_events(1)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["status"], "confirmed")


class DemoIsolationTests(TemporaryDatabaseTestCase):
    def test_seeded_camera_rows_do_not_replace_live_source(self) -> None:
        day = date.today()
        started_at = datetime.combine(day, time(9)).astimezone()
        repository.replace_events(
            1,
            "camera",
            day,
            day,
            [self._camera_event("camera", started_at, 12)],
        )
        repository.replace_events(
            1,
            "mock",
            day,
            day,
            [
                EyeUsageEvent(
                    source="mock",
                    event_type="screen_session",
                    started_at=started_at,
                    ended_at=started_at + timedelta(minutes=45),
                    app_name="演示作业",
                )
            ],
        )

        seed_loop_demo.seed_camera_minutes(day, day)

        self.assertEqual(repository.count_events(1, "camera", day), 1)
        self.assertGreater(repository.count_events(1, "camera_mock", day), 0)

    def test_demo_database_is_not_the_live_database(self) -> None:
        self.assertNotEqual(
            seed_loop_demo.DEMO_DATABASE_PATH.resolve(),
            config.DEFAULT_DATABASE_PATH.resolve(),
        )


if __name__ == "__main__":
    unittest.main()
