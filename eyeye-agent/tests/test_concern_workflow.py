"""Exercise the concern flow against an isolated SQLite database."""
from datetime import date, timedelta
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from app import config
from app.main import app
from app.storage import repository, loop_repo


class ConcernWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous = config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE
        config.DATA_DIR = Path(self.temp.name)
        config.DATABASE_PATH = config.DATA_DIR / "test.sqlite3"
        config.CAMERA_SOURCE = "camera_mock"
        repository.initialize_database()
        repository.upsert_user(1, "测试儿童一", "child")
        repository.upsert_user(2, "测试儿童二", "child")
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        config.DATA_DIR, config.DATABASE_PATH, config.CAMERA_SOURCE = self.previous
        self.temp.cleanup()

    def request(self, method, path, child=1, **kwargs):
        return self.client.request(method, path, headers={"X-EyeEye-Child": str(child)}, **kwargs)

    def create(self, **kwargs):
        response = self.request("POST", "/loop/concerns", json={"problem_id": "frequent_blink", "observation_enabled": False, **kwargs})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def workspace(self, identifier, suffix=""):
        with patch("app.concern_workflow.detect.scan"), patch("app.concern_workflow.rules.evaluate"):
            response = self.request("GET", f"/loop/concerns/{identifier}/workspace{suffix}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def event(self, offset=0, kind="frequent_blink", user=1, status="pending"):
        day = (date.today() - timedelta(days=offset)).isoformat()
        return loop_repo.add_candidate_event(user, kind, day, day, 1, 60, f"观察表现 {offset}", status)

    def test_catalog_creation_persists_free_description_and_explicit_observation(self):
        catalog = self.request("GET", "/loop/concern-problems").json()
        self.assertEqual(len(catalog["problems"]), 5)
        identifier = self.create(title="客户端不能覆盖受控标题", description="  做作业时出现，孩子说有些累  ", observation_enabled=True)
        record = self.request("GET", f"/loop/concerns/{identifier}").json()
        self.assertEqual(record["title"], "频繁眨眼")
        self.assertEqual(record["description"], "做作业时出现，孩子说有些累")
        self.assertEqual(record["problem_id"], "frequent_blink")
        self.assertEqual(record["observation_enabled"], 1)
        repository.initialize_database()
        self.assertEqual(self.request("GET", f"/loop/concerns/{identifier}").json()["problem_id"], "frequent_blink")
        for payload in [{"problem_id": "made_up"}, {"problem_id": "blurry", "observation_enabled": True}, {"title": "   "}]:
            self.assertEqual(self.request("POST", "/loop/concerns", json=payload).status_code, 422)

    def test_legacy_concerns_remain_readable_and_can_opt_in_without_rewriting_their_title(self):
        record = loop_repo.create_concern(1, "原有的自定义关注事项", "保留原描述", "parent")
        data = self.workspace(record["id"])
        self.assertIsNone(data["problem"])
        self.assertFalse(data["observation"]["enabled"])
        updated = self.request("PATCH", f"/loop/concerns/{record['id']}/observation", json={"problem_id": "frequent_blink", "enabled": True})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(self.workspace(record["id"])["concern"]["title"], "原有的自定义关注事项")

    def test_only_matching_records_are_linked_and_pause_keeps_old_links(self):
        own = self.event()
        self.event(kind="close_distance")
        self.event(user=2)
        identifier = self.create()
        self.assertEqual(self.workspace(identifier)["events"]["items"], [])
        self.request("PATCH", f"/loop/concerns/{identifier}/observation", json={"problem_id": "frequent_blink", "enabled": True})
        self.assertEqual([event["id"] for event in self.workspace(identifier)["events"]["items"]], [own])
        self.request("PATCH", f"/loop/concerns/{identifier}/observation", json={"problem_id": "frequent_blink", "enabled": False})
        self.event(offset=1)
        self.assertEqual([event["id"] for event in self.workspace(identifier)["events"]["items"]], [own])

    def test_source_event_requires_confirmation_and_matching_child_and_problem(self):
        event = self.event()
        other = self.event(user=2, status="confirmed")
        for source, topic, status in [(event, "frequent_blink", 422), (other, "frequent_blink", 404)]:
            self.assertEqual(self.request("POST", "/loop/concerns", json={"problem_id": topic, "source_event_id": source}).status_code, status)
        self.request("POST", f"/loop/candidate-events/{event}/decision", json={"decision": "confirmed"})
        self.assertEqual(self.request("POST", "/loop/concerns", json={"problem_id": "close_distance", "source_event_id": event}).status_code, 422)
        identifier = self.create(source_event_id=event)
        self.assertEqual(self.workspace(identifier)["events"]["items"][0]["id"], event)
        self.request("POST", f"/loop/candidate-events/{event}/decision", json={"decision": "dismissed"})
        self.assertEqual(self.workspace(identifier)["events"]["items"][0]["status"], "dismissed")
        self.assertEqual(self.request("GET", "/loop/candidate-events?status=pending").json()["pagination"]["total"], 0)

    def test_detail_notes_consultation_and_doctor_reply_form_one_thread(self):
        identifier = self.create()
        other_concern = self.create(problem_id="close_distance")
        self.request("POST", f"/loop/concerns/{identifier}/notes", json={"content": "周三放学后出现，孩子说有点累"})
        package = self.request("POST", "/loop/visit-packages", json={"concern_id": identifier, "question": "请看看这次记录", "shared_sections": ["concern"]}).json()
        snapshot = self.request("GET", f"/loop/visit-packages/{package['id']}").json()
        self.assertEqual(snapshot["summary"]["concern"]["parent_notes"][0]["content"], "周三放学后出现，孩子说有点累")
        self.request("POST", f"/loop/concerns/{identifier}/notes", json={"content": "提交咨询后新增加的记录"})
        saved = self.request("GET", f"/loop/visit-packages/{package['id']}").json()
        self.assertEqual(len(saved["summary"]["concern"]["parent_notes"]), 1)
        self.request("POST", "/loop/doctor/plans", json={"package_id": package["id"], "stage": "risk_watch", "doctor_record": "仅为关联测试的医生回复", "parent_actions": ["继续记录具体场景"], "child_actions": [], "review_in_days": 30})
        data = self.workspace(identifier)
        self.assertEqual(data["replies"]["items"][0]["doctor_plan"]["doctor_record"], "仅为关联测试的医生回复")
        self.assertTrue(any(item["kind"] == "parent_note" for item in data["timeline"]["items"]))
        self.assertTrue(any(item["kind"] == "plan" for item in data["timeline"]["items"]))
        self.assertEqual(self.workspace(other_concern)["replies"]["pagination"]["total"], 0)
        self.assertEqual(self.request("POST", "/loop/visit-packages", json={"concern_id": identifier, "question": "不能绕过共享选择", "shared_sections": ["behavior"]}).status_code, 422)

    def test_workspace_pagination_and_cross_child_access(self):
        identifier = self.create(observation_enabled=True)
        for index in range(9):
            self.event(offset=index)
            self.request("POST", f"/loop/concerns/{identifier}/notes", json={"content": f"补充 {index}"})
        data = self.workspace(identifier, "?event_page=3&timeline_page=2")
        self.assertEqual(data["events"]["pagination"]["total"], 9)
        self.assertEqual(len(data["events"]["items"]), 1)
        self.assertEqual(data["timeline"]["pagination"]["page"], 2)
        self.assertEqual(self.request("GET", f"/loop/concerns/{identifier}/workspace", child=2).status_code, 404)
        self.assertEqual(self.request("PATCH", f"/loop/concerns/{identifier}/observation", child=2, json={"problem_id": "frequent_blink", "enabled": False}).status_code, 404)

    def test_prompt_displays_saved_facts_and_does_not_claim_reviewed_knowledge_or_video(self):
        prompt = loop_repo.create_check_prompt(1, "R001", "0.1-draft", date.today().isoformat(), {"events": 2, "observed_days": 4, "window_days": 14}, "原型检查提示")
        data = self.request("GET", f"/loop/check-prompts/{prompt['id']}").json()
        self.assertEqual(data["facts"]["observed_days"], 4)
        self.assertFalse(data["rule_reviewed"])
        self.assertTrue(all(item["review_status"] == "pending" for item in data["knowledge"]))
        self.assertEqual(self.request("GET", f"/loop/check-prompts/{prompt['id']}", child=2).status_code, 404)
        event = self.event()
        event_data = self.request("GET", f"/loop/candidate-events/{event}").json()
        self.assertEqual(event_data["clips"], [])
        self.assertEqual(event_data["clip_status"], "not_connected")
