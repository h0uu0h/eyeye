from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException

from app import config, loop_api
from app.storage import loop_repo, repository


class PrototypeFlowTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self._previous = (config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE)
        config.DATA_DIR = Path(self._temp.name)
        config.DATABASE_PATH = config.DATA_DIR / "prototype.sqlite3"
        config.CAMERA_SOURCE = "camera_mock"
        repository.initialize_database()
        repository.upsert_user(1, "测试儿童", "child")

    def tearDown(self) -> None:
        config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE = self._previous
        self._temp.cleanup()

    def test_concerns_use_shared_pagination_contract(self) -> None:
        for index in range(13):
            loop_repo.create_concern(1, f"关注事项 {index + 1}", None, "parent")

        result = loop_api.concerns(page=2, page_size=5)

        self.assertEqual(len(result["concerns"]), 5)
        self.assertEqual(result["pagination"], {
            "page": 2,
            "page_size": 5,
            "total": 13,
            "total_pages": 3,
        })

    def test_unconfirmed_upload_is_not_shared_with_doctor(self) -> None:
        imported = loop_api.import_demo_record(loop_api.DemoRecordIn(file_name="检查单.pdf"))

        private_package = loop_api.create_visit_package(loop_api.PackageIn(
            question="最近看黑板模糊，需要准备什么？",
            shared_sections=["behavior"],
        ))
        private_detail = loop_api.visit_package_detail(private_package["id"])
        self.assertEqual(private_detail["summary"]["medical_records"], [])

        loop_api.confirm_demo_record(imported["id"])
        shared_package = loop_api.create_visit_package(loop_api.PackageIn(
            question="请一起看看这份检查资料。",
            shared_sections=["medical_records"],
        ))
        shared_detail = loop_api.visit_package_detail(shared_package["id"])
        self.assertEqual(len(shared_detail["summary"]["medical_records"]), 1)
        self.assertEqual(
            shared_detail["summary"]["medical_records"][0]["data"]["review_status"],
            "已核对",
        )

    def test_doctor_plan_closes_package_and_cannot_be_submitted_twice(self) -> None:
        package = loop_api.create_visit_package(loop_api.PackageIn())
        payload = loop_api.PlanIn(
            package_id=package["id"],
            stage="risk_watch",
            doctor_record="继续观察，并按期复查。",
            parent_actions=["记录具体发生场景"],
            child_actions=["不舒服时告诉家人"],
            review_in_days=30,
        )

        loop_api.create_plan(payload)
        detail = loop_api.visit_package_detail(package["id"])
        self.assertEqual(detail["status"], "replied")
        self.assertEqual(loop_repo.current_stage(1), "risk_watch")

        with self.assertRaises(HTTPException) as raised:
            loop_api.create_plan(payload)
        self.assertEqual(raised.exception.status_code, 409)

    def test_doctor_queue_paginates_without_losing_pending_total(self) -> None:
        for _index in range(7):
            loop_api.create_visit_package(loop_api.PackageIn())

        result = loop_api.doctor_queue(page=2, page_size=3)

        self.assertEqual(len(result["queue"]), 3)
        self.assertEqual(result["pending_total"], 7)
        self.assertEqual(result["pagination"]["total_pages"], 3)

    def test_consultation_requires_an_explicit_share_choice(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            loop_api.create_visit_package(loop_api.PackageIn(
                question="请医生看看下一步要记录什么。",
                shared_sections=[],
            ))
        self.assertEqual(raised.exception.status_code, 422)

    def test_mock_appointment_can_be_booked_paginated_and_cancelled(self) -> None:
        slot = loop_api.appointment_slots()["slots"][0]
        created = loop_api.create_appointment(loop_api.AppointmentIn(
            doctor_name="林医生",
            starts_at=slot["starts_at"],
        ))

        page = loop_api.appointments(page=1, page_size=1)
        self.assertEqual(page["pagination"]["total"], 1)
        self.assertEqual(page["appointments"][0]["status"], "booked")

        with self.assertRaises(HTTPException) as raised:
            loop_api.create_appointment(loop_api.AppointmentIn(
                doctor_name="林医生",
                starts_at=slot["starts_at"],
            ))
        self.assertEqual(raised.exception.status_code, 409)

        cancelled = loop_api.cancel_appointment(created["id"])
        self.assertEqual(cancelled["appointment"]["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
