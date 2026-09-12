"""Isolated HTTP tests; never mutate the user's demo database or call a model."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.storage import db, loop_repo, repository
from app.tools.query_usage_data import query_usage_data


EXAM = dict(record_date=date.today().isoformat(), hospital="测试演示门诊", va_right="4.9", va_left="5.0",
            se_right="-0.50D", se_left="+0.25D", axial_right="23.5mm", axial_left="23.1mm", note="仅为测试", confirm=True)


class FakeAgent:
    def has_live_session(self, identifier):
        return False

    def forget_session(self, identifier):
        pass

    def run_events(self, message, session_id, user_id):
        yield {"type": "reply", "content": f"当前儿童 {user_id} 的演示回复", "session_id": f"mock-{user_id}"}


class CompletionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous = config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE
        config.DATA_DIR = Path(self.temp.name)
        config.DATABASE_PATH = config.DATA_DIR / "test.sqlite3"
        config.CAMERA_SOURCE = "camera_mock"
        repository.initialize_database()
        repository.upsert_user(1, "原有儿童", "child")
        repository.upsert_user(2, "另一个儿童", "child")
        self.previous_agents = getattr(app.state, "agent", None), getattr(app.state, "child_agents", None)
        app.state.agent = FakeAgent()
        app.state.child_agents = {2: FakeAgent()}
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE = self.previous
        app.state.agent, app.state.child_agents = self.previous_agents
        self.temp.cleanup()

    def request(self, method, url, child=1, **kwargs):
        return self.client.request(method, url, headers={"X-EyeEye-Child": str(child)}, **kwargs)

    def post(self, path, payload=None, child=1):
        response = self.request("POST", path, child, json=payload) if payload is not None else self.request("POST", path, child)
        self.assertLess(response.status_code, 300, response.text)
        return response.json()

    def get(self, path, child=1):
        response = self.request("GET", path, child)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_care_stage_follows_doctor_plan_and_is_isolated_per_child(self):
        self.assertIsNone(self.get("/loop/plan")["plan"])
        self.assertEqual(self.get("/loop/overview")["stage"], {
            "value": "prevention", "label": "常规预防", "set_by": None,
        })
        for stage, label in [("prevention", "常规预防"), ("risk_watch", "风险观察"), ("myopia_control", "近视防控")]:
            package = self.post("/loop/visit-packages", {})
            self.post("/loop/doctor/plans", dict(
                package_id=package["id"], stage=stage, doctor_record="阶段回流测试",
                parent_actions=["记录执行体验"], child_actions=["告诉家人自己的感受"],
                review_in_days=30,
            ))
            self.assertEqual(self.get("/loop/plan")["plan"]["stage"], {"value": stage, "label": label})
            self.assertEqual(self.get("/loop/overview")["stage"], {"value": stage, "label": label, "set_by": "doctor"})
            self.assertEqual(self.get("/loop/child/today")["stage_label"], label)
            self.assertIsNone(self.get("/loop/plan", 2)["plan"])

    def test_children_and_collaboration_persist_with_pagination(self):
        for index in range(6):
            self.post("/loop/children", dict(nickname=f"新儿童{index}", age=8, relationship="妈妈", permissions=["camera"], bound=True))
        result = self.get("/loop/children?page=2&page_size=3")
        self.assertEqual(result["pagination"]["total"], 8)
        self.assertEqual(len(result["children"]), 3)
        self.assertTrue(self.get("/loop/children")["children"][0]["legacy"])
        member = self.post("/loop/family-members", dict(name="爸爸", role="viewer"))
        self.assertEqual(self.get("/loop/family-members", 2)["members"], [])
        self.post(f"/loop/family-members/{member['id']}/decision", dict(decision="accept"))
        self.assertEqual(self.get("/loop/family-members")["members"][0]["status"], "active")
        self.post(f"/loop/family-members/{member['id']}/decision", dict(decision="revoke"))
        self.assertEqual(self.request("POST", f"/loop/family-members/{member['id']}/decision", json=dict(decision="accept")).status_code, 409)

    def test_parallel_child_requests_do_not_share_context(self):
        def write(index):
            child = index % 2 + 1
            return self.request("POST", "/loop/feelings", child, json={"feeling": "fine" if child == 1 else "tired"}).status_code
        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertTrue(all(status < 300 for status in pool.map(write, range(18))))
        self.assertEqual({row["feeling"] for row in loop_repo.list_feelings(1)}, {"fine"})
        self.assertEqual({row["feeling"] for row in loop_repo.list_feelings(2)}, {"tired"})
        self.assertEqual(len(loop_repo.list_feelings(1)), 9)
        self.assertEqual(self.request("GET", "/dashboard?user_id=2").status_code, 422)
        self.assertEqual(self.request("GET", "/loop/records", 999).status_code, 404)

    def test_cross_child_objects_are_not_readable_or_mutable(self):
        concern = self.post("/loop/concerns", dict(title="仅属于孩子一", origin="parent"))
        record = self.post("/loop/records/import-demo", dict(file_name="孩子一.pdf"))
        package = self.post("/loop/visit-packages", {})
        self.assertEqual(self.get("/loop/concerns", 2)["concerns"], [])
        self.assertEqual(self.get("/loop/records", 2)["records"], [])
        for path in (f"/loop/concerns/{concern['id']}", f"/loop/visit-packages/{package['id']}"):
            self.assertEqual(self.request("GET", path, 2).status_code, 404)
        self.assertEqual(self.request("PATCH", f"/loop/records/{record['id']}", 2, json=EXAM).status_code, 404)
        self.assertEqual(self.request("POST", "/loop/visit-packages", 2, json={"concern_id": concern["id"]}).status_code, 404)

    def test_record_correction_updates_dashboard_and_new_snapshot_only(self):
        imported = self.post("/loop/records/import-demo", dict(file_name="原件.pdf"))
        self.assertIsNone(self.get("/dashboard")["medical"])
        path = f"/loop/records/{imported['id']}"
        result = self.request("PATCH", path, json=EXAM)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.get("/dashboard")["medical"]["data"]["va_right"], "4.9")
        package = self.post("/loop/visit-packages", dict(question="核对检查", shared_sections=["medical_records"]))
        self.request("PATCH", path, json={**EXAM, "va_right": "4.8", "confirm": False})
        self.assertIsNone(self.get("/dashboard")["medical"])
        old = self.get(f"/loop/visit-packages/{package['id']}")
        self.assertEqual(old["summary"]["medical_records"][0]["data"]["va_right"], "4.9")
        record = self.get("/loop/records")["records"][0]
        self.assertEqual(record["data"]["original_snapshot"]["va_right"], "5.0")
        self.assertEqual(self.get("/loop/timeline?kind=record")["pagination"]["total"], 1)

    def test_slots_and_conversations_have_complete_pagination(self):
        first = self.get("/loop/appointment-slots?page=1&page_size=3")
        second = self.get("/loop/appointment-slots?page=2&page_size=3")
        self.assertEqual(first["pagination"]["total"], 6)
        self.assertFalse({slot["starts_at"] for slot in first["slots"]} & {slot["starts_at"] for slot in second["slots"]})
        for index in range(12):
            self.post("/conversations", dict(first_message=f"测试对话{index}"), child=2)
        self.assertEqual(len(self.get("/conversations?page=2&page_size=5", 2)["conversations"]), 5)
        self.assertEqual(self.get("/conversations?query=对话11", 2)["pagination"]["total"], 1)
        self.assertEqual(self.get("/conversations")["conversations"], [])
        self.assertEqual(self.request("GET", "/conversations?page=0").status_code, 422)

    def test_stream_messages_keep_selected_child_and_are_isolated(self):
        chat = self.post("/conversations", dict(first_message="你好"), child=2)
        response = self.request("POST", f"/conversations/{chat['id']}/chat/stream", 2, json=dict(message="你好"))
        self.assertIn("当前儿童 2", response.text)
        detail = self.get(f"/conversations/{chat['id']}", 2)
        self.assertEqual(len(detail["messages"]), 2)
        self.assertEqual(self.request("GET", f"/conversations/{chat['id']}").status_code, 404)
        self.assertEqual(self.request("DELETE", f"/conversations/{chat['id']}").status_code, 404)

    def test_agent_tool_binding_rejects_other_children(self):
        with patch.dict(os.environ, {"EYEYE_ACTIVE_USER_ID": "2"}):
            with self.assertRaises(ValueError):
                query_usage_data(1, date.today().isoformat(), date.today().isoformat())
            self.assertFalse(query_usage_data(2, date.today().isoformat(), date.today().isoformat())["found"])

    def appointment(self):
        slot = self.get("/loop/appointment-slots")["slots"][0]
        return self.post("/loop/appointments", dict(starts_at=slot["starts_at"]))

    def test_recheck_attendance_result_and_plan_close_atomically(self):
        appointment = self.appointment()
        path = f"/loop/appointments/{appointment['id']}/attend"
        self.assertEqual(self.request("POST", path, 2, json=EXAM).status_code, 404)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.post(path, EXAM), range(2)))
        self.assertEqual(results[0]["recheck"]["id"], results[1]["recheck"]["id"])
        package = results[0]["recheck"]["package_id"]
        self.assertEqual(self.request("POST", f"/loop/appointments/{appointment['id']}/cancel").status_code, 409)
        plan = dict(package_id=package, stage="risk_watch", doctor_record="演示复查后计划", parent_actions=["陪伴执行"], child_actions=["复查后的新行动"], review_in_days=30)
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(lambda _: self.request("POST", "/loop/doctor/plans", json=plan).status_code, range(2)))
        self.assertEqual(sorted(statuses), [201, 409])
        self.assertEqual(self.get("/loop/appointments")["appointments"][0]["status"], "completed")
        self.assertEqual(self.get("/loop/child/today")["actions"][0]["text"], "复查后的新行动")
        self.assertIsNone(self.get("/loop/plan", 2)["plan"])
        self.assertEqual(self.get("/loop/records")["pagination"]["total"], 1)

    def test_cancelled_appointment_cannot_attend(self):
        appointment = self.appointment()
        self.post(f"/loop/appointments/{appointment['id']}/cancel")
        self.assertEqual(self.request("POST", f"/loop/appointments/{appointment['id']}/attend", json=EXAM).status_code, 409)

    def test_parallel_booking_keeps_one_reservation(self):
        slot = self.get("/loop/appointment-slots")["slots"][0]
        with ThreadPoolExecutor(max_workers=3) as pool:
            statuses = list(pool.map(lambda _: self.request("POST", "/loop/appointments", json={"starts_at": slot["starts_at"]}).status_code, range(3)))
        self.assertEqual(sorted(statuses), [201, 409, 409])
        self.assertEqual(self.get("/loop/appointments")["pagination"]["total"], 1)

    def invitation(self):
        action = self.get("/loop/child/today")["actions"][0]
        invite = self.post("/loop/child/partner", dict(action_id=action["id"], reminder="watch"))
        return f"/loop/child/partner/{invite['id']}/decision"

    def test_accepting_is_not_completing_and_retries_do_not_double_count(self):
        path = self.invitation()
        self.assertEqual(self.request("POST", path, 2, json=dict(decision="accept")).status_code, 404)
        self.post(path, dict(decision="accept"))
        self.assertEqual(loop_repo.list_actions(1), [])
        self.assertEqual(self.get("/loop/child/partner")["session"]["state"], "active")
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: self.post(path, dict(decision="complete")), range(2)))
        self.assertEqual(len(loop_repo.list_actions(1)), 1)
        self.assertEqual(loop_repo.list_actions(1)[0]["autonomy"], "invited")

    def test_snooze_survives_reload_and_due_time_restores_invitation(self):
        path = self.invitation()
        self.post(path, dict(decision="snooze"))
        self.assertEqual(self.get("/loop/child/partner")["session"]["state"], "snoozed")
        with db.connection() as conn:
            conn.execute("UPDATE partner_sessions SET due_at=?", ((datetime.now().astimezone() - timedelta(seconds=1)).isoformat(),))
            conn.commit()
        self.assertEqual(self.get("/loop/child/partner")["session"]["state"], "offered")
        self.post(path, dict(decision="accept"))
        self.post(path, dict(decision="complete"))
        self.assertEqual(loop_repo.list_actions(1)[0]["autonomy"], "negotiated")

    def test_replaced_plan_cancels_stale_reminder(self):
        plan = dict(stage="prevention", doctor_record="演示", child_actions=["旧行动"])
        self.post("/loop/doctor/plans", plan)
        path = self.invitation()
        self.post(path, dict(decision="accept"))
        self.post("/loop/doctor/plans", {**plan, "child_actions": ["新行动"]})
        self.assertEqual(self.request("POST", path, json=dict(decision="complete")).status_code, 409)
        self.assertEqual(self.get("/loop/child/partner")["session"]["state"], "cancelled")
        self.assertEqual(loop_repo.list_actions(1), [])


if __name__ == "__main__":
    unittest.main()
