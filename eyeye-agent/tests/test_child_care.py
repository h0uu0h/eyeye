"""儿童端关怀能力回归：感受表达、任务自主安排、周回顾节点。"""
from pathlib import Path
import tempfile
import unittest
from fastapi.testclient import TestClient
from app import config
from app.main import app
from app.storage import loop_repo, repository


class ChildCareTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous = config.DATA_DIR, config.DATABASE_PATH
        config.DATA_DIR = Path(self.temp.name)
        config.DATABASE_PATH = config.DATA_DIR / 'test.sqlite3'
        repository.initialize_database()
        repository.upsert_user(1, '测试小芽', 'child')
        repository.upsert_user(2, '测试小树', 'child')
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        config.DATA_DIR, config.DATABASE_PATH = self.previous
        self.temp.cleanup()

    def req(self, path, data=None, child=1, expect=None):
        response = self.client.request('GET' if data is None else 'POST', path,
                                       headers={'X-EyeEye-Child': str(child)}, **({'json': data} if data is not None else {}))
        self.assertEqual(response.status_code, expect or (200 if data is None else response.status_code), response.text)
        return response

    def test_unwilling_feeling_reaches_today(self):
        response = self.client.post('/loop/feelings', json={'feeling': 'unwilling'}, headers={'X-EyeEye-Child': '1'})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()['label'], '现在不想做')
        today = self.req('/loop/child/today').json()
        self.assertIn('现在不想做', today['feelings_today'])
        self.assertEqual(self.req('/loop/child/today', child=2).json()['feelings_today'], [])

    def test_day_plan_orders_and_defers(self):
        today = self.req('/loop/child/today').json()
        ids = [action['id'] for action in today['actions']]
        self.assertEqual(len(ids), 3)
        arranged = self.client.post('/loop/child/plan', headers={'X-EyeEye-Child': '1'},
                                    json={'order': [ids[2], ids[0], ids[1]], 'deferred': [ids[0]]})
        self.assertEqual(arranged.status_code, 200, arranged.text)
        actions = arranged.json()['actions']
        self.assertEqual([action['id'] for action in actions], [ids[2], ids[1], ids[0]])
        self.assertTrue(actions[-1]['deferred'])
        self.assertFalse(actions[0]['deferred'])
        # 安排只影响呈现：任务照常可完成，其他儿童不受影响。
        self.assertEqual([a['id'] for a in self.req('/loop/child/today', child=2).json()['actions']], ids)
        unknown = self.client.post('/loop/child/plan', json={'order': ['default:nope']}, headers={'X-EyeEye-Child': '1'})
        self.assertEqual(unknown.status_code, 422)

    def test_weekly_review_gated_by_stage(self):
        state = self.req('/loop/child/review').json()
        self.assertFalse(state['available'])
        blocked = self.client.post('/loop/child/review', headers={'X-EyeEye-Child': '1'},
                                   json={'clarity': 'clear', 'tired': 'rarely'})
        self.assertEqual(blocked.status_code, 409)

        loop_repo.create_doctor_plan(1, None, 'risk_watch', '开始每周观察', [], [], None)
        state = self.req('/loop/child/review').json()
        self.assertTrue(state['available'])
        self.assertFalse(state['done'])
        self.assertEqual([q['id'] for q in state['questions']], ['clarity', 'tired'])

        first = self.client.post('/loop/child/review', headers={'X-EyeEye-Child': '1'},
                                 json={'clarity': 'sometimes_blurry', 'tired': 'sometimes', 'note': ' 看黑板有点花 '})
        self.assertEqual(first.status_code, 201, first.text)
        self.assertTrue(first.json()['created'])
        again = self.client.post('/loop/child/review', headers={'X-EyeEye-Child': '1'},
                                 json={'clarity': 'clear', 'tired': 'rarely'})
        self.assertFalse(again.json()['created'])

        done = self.req('/loop/child/review').json()
        self.assertTrue(done['done'])
        answers = {answer['id']: answer for answer in done['review']['answers']}
        self.assertEqual(answers['clarity']['label'], '有时候有点模糊')
        self.assertEqual(done['review']['note'], '看黑板有点花')
        # 周回顾按儿童隔离；另一个孩子仍处于常规预防阶段。
        self.assertFalse(self.req('/loop/child/review', child=2).json()['available'])


if __name__ == '__main__':
    unittest.main()
