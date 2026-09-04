from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime, time, timedelta
from pathlib import Path
from unittest.mock import patch

from app import config
from app.core import camera_status
from app.datasources.base import EyeUsageEvent
from app.storage import repository
from scripts import track_camera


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
    def _event(started_at: datetime, ended_at: datetime, blink_count: int) -> EyeUsageEvent:
        return EyeUsageEvent(
            source="camera",
            event_type="camera_minute",
            started_at=started_at,
            ended_at=ended_at,
            meta={"presence_ratio": 0.9, "blink_count": blink_count},
        )


class CameraPersistenceTests(TemporaryDatabaseTestCase):
    def test_upsert_preserves_earlier_runs_and_updates_partial_bucket(self) -> None:
        day = date.today()
        first_start = datetime.combine(day, time(9)).astimezone()
        second_start = datetime.combine(day, time(10)).astimezone()
        repository.upsert_events(
            1,
            "camera",
            [self._event(first_start, first_start + timedelta(seconds=30), 4)],
        )
        repository.upsert_events(
            1,
            "camera",
            [
                self._event(first_start, first_start + timedelta(minutes=1), 12),
                self._event(second_start, second_start + timedelta(minutes=1), 10),
            ],
        )

        events = repository.query_events(
            1, day, day, source="camera", event_type="camera_minute"
        )
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0]["meta"]["blink_count"], 12)

    def test_flush_persists_events_and_runs_detection(self) -> None:
        started_at = datetime.now().astimezone().replace(second=0, microsecond=0)

        class Source:
            name = "camera"

            def collect(self, _since):
                return [
                    CameraPersistenceTests._event(
                        started_at, started_at + timedelta(minutes=1), 12
                    )
                ]

        with patch("scripts.track_camera.detect.scan") as scan:
            count = track_camera.flush(Source(), started_at)

        self.assertEqual(count, 1)
        scan.assert_called_once_with(1, source="camera")


class CameraStatusTests(TemporaryDatabaseTestCase):
    def test_status_round_trip(self) -> None:
        camera_status.write_status("calibrating", "正在校准")
        self.assertEqual(camera_status.read_status()["state"], "calibrating")

    def test_mock_source_reports_demo_without_runtime_file(self) -> None:
        config.CAMERA_SOURCE = "camera_mock"
        status = camera_status.read_status()
        self.assertEqual(status["state"], "demo")


if __name__ == "__main__":
    unittest.main()
