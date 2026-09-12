"""Exercise source changes through the dashboard, MCP and consultation snapshots."""
import json
import tempfile
import unittest
from datetime import date, datetime, time, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from app import config
from app.core.coverage import CAMERA_METRICS
from app.core.agent import _result_preview
from app.main import app
from app.mcp_server import call_tool_payload
from app.datasources.base import EyeUsageEvent
from app.storage import db, loop_repo, repository
from app.tools.query_behavior_stats import query_behavior_stats


class BehaviorQualityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous = config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE
        config.DATA_DIR = Path(self.temp.name)
        config.DATABASE_PATH = config.DATA_DIR / "test.sqlite3"
        config.CAMERA_SOURCE = "camera_mock"
        repository.initialize_database()
        repository.upsert_user(1, "统计质量测试", "child")
        self.client = TestClient(app)
        self.end = date.today()
        self.start = self.end - timedelta(days=6)

    def tearDown(self):
        self.client.close()
        config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE = self.previous
        self.temp.cleanup()

    def seed(self, counts, *, user=1, screen=100, presence=0.9, invalid=0):
        repository.upsert_user(user, f"测试儿童{user}", "child")
        screens, camera = [], []
        for index, count in enumerate(counts):
            stamp = datetime.combine(self.start + timedelta(days=index), time(9)).astimezone()
            screens.append(EyeUsageEvent(source="mock", event_type="screen_session", started_at=stamp,
                                        ended_at=stamp + timedelta(minutes=screen), app_name="测试阅读"))
            for minute in range(count + invalid):
                valid = minute < count
                cursor = stamp + timedelta(minutes=minute)
                camera.append(EyeUsageEvent(source="camera_mock", event_type="camera_minute", started_at=cursor,
                    ended_at=cursor + timedelta(minutes=1), meta={
                        "presence_ratio": presence if valid else 0.1,
                        "blink_count": (index + 1) * 10 if valid else 999,
                        "avg_distance_cm": (index + 3) * 10 if valid else 1,
                        "min_distance_cm": (index + 3) * 10 if valid else 1,
                    }))
            camera.append(EyeUsageEvent(source="camera_mock", event_type="screen_break", started_at=stamp + timedelta(minutes=90),
                                       ended_at=stamp + timedelta(minutes=93)))
        repository.replace_events(user, "mock", self.start, self.end, screens)
        repository.rebuild_daily_summaries(user, self.start, self.end)
        repository.replace_events(user, "camera_mock", self.start, self.end, camera)

    def query(self, user=1):
        return query_behavior_stats(user, self.start.isoformat(), self.end.isoformat())

    def get(self, url):
        response = self.client.get(url)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def package(self, sections=None):
        response = self.client.post("/loop/visit-packages", json={"question": "核对事实摘要", "shared_sections": sections or ["behavior", "medical_records"]})
        self.assertEqual(response.status_code, 201, response.text)
        return self.get(f"/loop/visit-packages/{response.json()['id']}")

    def assert_hidden(self, result):
        for key in CAMERA_METRICS:
            self.assertIsNone(result[key], key)

    def test_invalid_observation_is_hidden_across_all_consumers_but_other_sources_remain(self):
        self.seed([30, 30, 30], presence=0.1)
        loop_repo.add_medical_record(1, self.end.isoformat(), "exam", "hospital_mock", {"va_right": "5.0"})
        result = self.query()
        self.assertTrue(result["found"])
        self.assertFalse(result["sufficient"])
        self.assertEqual(result["coverage"]["covered_min"], 0)
        self.assert_hidden(result)
        for day in result["daily"]:
            self.assert_hidden(day)
        tool = call_tool_payload("query_behavior_stats", {"user_id": 1, "start_date": self.start.isoformat(), "end_date": self.end.isoformat()})
        self.assert_hidden(tool)
        dashboard = self.get("/dashboard")
        self.assert_hidden(dashboard["behavior"])
        self.assertEqual(dashboard["usage"]["total_screen_min"], 300)
        self.assertEqual(dashboard["medical"]["data"]["va_right"], "5.0")
        summary = self.package()["summary"]
        self.assert_hidden(summary["behavior"])
        self.assertEqual(summary["behavior"]["avg_daily_screen_min"], 100)
        self.assertEqual(len(summary["medical_records"]), 1)
        self.assertIn("不足", summary["coverage"]["message"])
        overview = self.get("/loop/overview")
        self.assertIn("不足", overview["conclusion"])
        self.assertEqual(overview["changes"], [])
        self.assertIsNone(self.get("/loop/child/today")["break_count_today"])

    def test_minute_day_and_coverage_requirements_each_block_statistics(self):
        for user, counts, screen in [(2, [30, 30], 100), (3, [10, 10, 10], 30), (4, [30, 30, 30], 1000)]:
            with self.subTest(user=user):
                self.seed(counts, user=user, screen=screen)
                result = self.query(user)
                self.assertFalse(result["sufficient"])
                self.assert_hidden(result)

    def test_single_day_query_can_report_supported_facts_without_a_multi_day_trend(self):
        self.seed([60])
        result = query_behavior_stats(1, self.start.isoformat(), self.start.isoformat())
        self.assertTrue(result["sufficient"])
        self.assertEqual(result["blinks_per_min"], 10)
        self.assertEqual(result["coverage"]["required_days"], 1)
        self.assertFalse(self.query()["sufficient"])

    def test_valid_minutes_use_one_denominator_and_low_coverage_days_do_not_distort_aggregate(self):
        self.seed([20, 30, 40, 10], presence=0.5, invalid=20)
        result = self.query()
        self.assertTrue(result["sufficient"])
        self.assertEqual(result["coverage"]["eligible_min"], 90)
        self.assertEqual(result["blinks_per_min"], 22.2)
        self.assertEqual(result["avg_distance_cm"], 42.2)
        self.assertEqual(result["min_distance_cm"], 30)
        self.assertEqual(result["break_count"], 3)
        self.assertEqual(result["break_total_min"], 9)
        self.assertEqual(result["daily"][0]["blinks_per_min"], 10)
        self.assert_hidden(result["daily"][3])

    def test_source_correction_changes_new_output_without_rewriting_old_snapshot(self):
        self.seed([20, 20, 20])
        old = self.package()
        self.assertTrue(old["summary"]["coverage"]["sufficient"])
        self.assertEqual(old["summary"]["behavior"]["blinks_per_min"], 20)
        with db.connection() as conn:
            original = conn.execute("SELECT summary FROM visit_packages WHERE id=?", (old["id"],)).fetchone()[0]
            conn.execute("UPDATE eye_usage_events SET meta=json_set(meta,'$.presence_ratio',0.1) WHERE source='camera_mock' AND event_type='camera_minute'")
            conn.commit()
        self.assert_hidden(self.get("/dashboard")["behavior"])
        self.assert_hidden(self.package()["summary"]["behavior"])
        reread = self.get(f"/loop/visit-packages/{old['id']}")
        self.assertEqual(reread["summary"]["behavior"]["blinks_per_min"], 20)
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT summary FROM visit_packages WHERE id=?", (old["id"],)).fetchone()[0], original)

    def test_legacy_snapshot_is_guarded_on_read_and_preserved_in_storage(self):
        legacy = {"coverage": {"covered_min": 0, "covered_days": 0, "coverage_rate": 0},
                  "behavior": {"blinks_per_min": 100, "avg_distance_cm": 25, "avg_daily_screen_min": 120},
                  "medical_records": [{"id": 42}]}
        identifier = loop_repo.create_visit_package(1, None, legacy)["id"]
        summary = self.get(f"/loop/visit-packages/{identifier}")["summary"]
        self.assert_hidden(summary["behavior"])
        self.assertEqual(summary["coverage"]["status"], "unverified")
        self.assertEqual(summary["medical_records"], [{"id": 42}])
        self.assertEqual(summary["behavior"]["avg_daily_screen_min"], 120)
        with db.connection() as conn:
            self.assertEqual(json.loads(conn.execute("SELECT summary FROM visit_packages WHERE id=?", (identifier,)).fetchone()[0]), legacy)

    def test_no_data_and_unshared_are_explicit_not_zero_measurements(self):
        result = self.query()
        self.assertFalse(result["found"])
        self.assert_hidden(result)
        self.seed([20, 20, 20])
        summary = self.package(["medical_records"])["summary"]
        self.assertEqual(summary["coverage"]["status"], "not_shared")
        self.assert_hidden(summary["behavior"])

    def test_long_tool_result_keeps_quality_evidence_parseable_for_the_chat_card(self):
        self.seed([30] * 7, presence=0.1)
        result = self.query()
        self.assertGreater(len(json.dumps(result)), 1500)
        preview = _result_preview(result)
        self.assertIsInstance(preview, dict)
        self.assertFalse(preview["sufficient"])
        self.assertEqual(preview["coverage"]["covered_min"], 0)
        self.assert_hidden(preview)

    def test_weak_coverage_does_not_leak_a_trend_or_trigger_long_use_prompt(self):
        self.seed([1, 1, 1, 1], screen=350)
        response = self.client.post("/loop/concerns", json={"problem_id": "long_near_use", "observation_enabled": True})
        self.assertEqual(response.status_code, 201, response.text)
        workspace = self.get(f"/loop/concerns/{response.json()['id']}/workspace")
        self.assertTrue(all(day["value"] is None for day in workspace["observation"]["trend"]))
        self.assertEqual(self.get("/loop/check-prompts")["prompts"], [])


if __name__ == "__main__":
    unittest.main()
