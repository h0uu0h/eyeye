from __future__ import annotations

import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

from app import config
from app import loop_api
from app.storage import loop_repo, repository


class TemporaryActionDatabaseTestCase(unittest.TestCase):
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


class ActionIdentityTests(TemporaryActionDatabaseTestCase):
    def test_same_title_family_items_keep_independent_counts(self) -> None:
        first = loop_repo.create_family_plan_item(1, "出门活动", "daily")
        second = loop_repo.create_family_plan_item(1, "出门活动", "daily")

        actions = loop_api.child_today()["actions"]
        self.assertEqual(
            [action["id"] for action in actions],
            [f"family:{first['id']}", f"family:{second['id']}"],
        )

        result = loop_api.complete_action(
            loop_api.ActionDone(action_id=f"family:{first['id']}")
        )
        self.assertTrue(result["created"])

        items = {item["id"]: item for item in loop_api.family_plan()["items"]}
        self.assertEqual(items[first["id"]]["completed_this_week"], 1)
        self.assertEqual(items[second["id"]]["completed_this_week"], 0)

    def test_same_text_doctor_and_family_actions_do_not_cross_attribute(self) -> None:
        family = loop_repo.create_family_plan_item(1, "放学后去户外", "daily")
        plan = loop_repo.create_doctor_plan(
            1,
            None,
            "prevention",
            "继续观察",
            [],
            [{"text": "放学后去户外"}],
            None,
        )

        actions = loop_api.child_today()["actions"]
        self.assertEqual({action["origin"] for action in actions}, {"doctor", "family"})
        doctor = next(action for action in actions if action["origin"] == "doctor")
        loop_api.complete_action(loop_api.ActionDone(action_id=doctor["id"]))

        family_view = loop_api.family_plan()["items"][0]
        self.assertEqual(family_view["id"], family["id"])
        self.assertEqual(family_view["completed_this_week"], 0)
        row = loop_repo.list_actions(1)[0]
        self.assertEqual(row["plan_id"], plan["id"])
        self.assertIsNone(row["family_plan_item_id"])

    def test_repeated_completion_is_idempotent_under_concurrency(self) -> None:
        item = loop_repo.create_family_plan_item(1, "调整坐姿", "daily")
        payload = loop_api.ActionDone(action_id=f"family:{item['id']}")

        with ThreadPoolExecutor(max_workers=12) as executor:
            results = list(executor.map(lambda _index: loop_api.complete_action(payload), range(24)))

        self.assertEqual(sum(bool(result["created"]) for result in results), 1)
        self.assertEqual(len(loop_repo.list_actions(1)), 1)

    def test_unavailable_action_id_is_rejected(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            loop_api.complete_action(loop_api.ActionDone(action_id="family:9999"))
        self.assertEqual(raised.exception.status_code, 404)

    def test_weekend_plan_only_appears_on_weekend(self) -> None:
        item = loop_repo.create_family_plan_item(1, "周末骑车", "weekend")

        _plan, friday_actions = loop_api._child_action_definitions(date(2026, 9, 4))
        _plan, saturday_actions = loop_api._child_action_definitions(date(2026, 9, 5))

        self.assertNotIn(f"family:{item['id']}", {action["id"] for action in friday_actions})
        self.assertIn(f"family:{item['id']}", {action["id"] for action in saturday_actions})


class ActionInputTests(unittest.TestCase):
    def test_blank_family_title_is_rejected(self) -> None:
        with self.assertRaises(ValidationError):
            loop_api.FamilyPlanItemIn(title=" \t ")

    def test_doctor_actions_are_trimmed_and_deduplicated(self) -> None:
        payload = loop_api.PlanIn(
            stage="prevention",
            doctor_record="  继续观察  ",
            child_actions=["  去户外  ", "去户外"],
        )
        self.assertEqual(payload.doctor_record, "继续观察")
        self.assertEqual(payload.child_actions, ["去户外"])


class LegacyActionMigrationTests(unittest.TestCase):
    def test_old_action_table_is_migrated_without_losing_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            previous = (config.DATA_DIR, config.DATABASE_PATH)
            config.DATA_DIR = Path(temporary)
            config.DATABASE_PATH = config.DATA_DIR / "legacy.sqlite3"
            try:
                database = sqlite3.connect(config.DATABASE_PATH)
                database.executescript(
                    """
                    CREATE TABLE action_log (
                        id INTEGER PRIMARY KEY,
                        user_id INTEGER NOT NULL,
                        plan_id INTEGER,
                        action_text TEXT NOT NULL,
                        completed_at TEXT NOT NULL,
                        autonomy TEXT NOT NULL
                    );
                    INSERT INTO action_log
                        (user_id, plan_id, action_text, completed_at, autonomy)
                    VALUES (1, NULL, '旧行动', '2026-09-01T10:00:00+08:00', 'self');
                    """
                )
                database.commit()
                database.close()

                repository.initialize_database()

                rows = loop_repo.list_actions(1)
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["action_text"], "旧行动")
                self.assertIsNone(rows[0]["action_id"])
            finally:
                config.DATA_DIR, config.DATABASE_PATH = previous


if __name__ == "__main__":
    unittest.main()
