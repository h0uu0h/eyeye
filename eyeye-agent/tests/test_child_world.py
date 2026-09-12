"""Game economy and away settlement regression tests, using an isolated database."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient
from app import config
from app.main import app
from app.storage import repository


class WorldTests(unittest.TestCase):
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

    def req(self, path='', data=None, child=1):
        response = self.client.request('GET' if data is None else 'POST', '/loop/child/world' + path,
                                       headers={'X-EyeEye-Child': str(child)}, **({'json': data} if data is not None else {}))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_task_reward_is_idempotent_and_child_scoped(self):
        state = self.req()
        task = {'action_id': state['today']['actions'][0]['id']}
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.req('/task', task), range(4)))
        self.assertEqual(self.req()['balance'], 18)
        self.assertEqual(self.req()['earned_today'], 6)
        self.assertEqual(self.req(child=2)['balance'], 12)
        self.assertFalse(self.req(child=2)['today']['actions'][0]['done'])

    def test_build_retry_stale_revision_and_refund(self):
        original = self.req()
        payload = dict(item='pond', x=5, y=5, revision=0, request_id='build-1')
        built = self.req('/build', payload)
        self.assertEqual(built['balance'], 9)
        self.assertEqual(self.req('/build', payload)['balance'], 9)
        stale = self.client.post('/loop/child/world/build', json={**payload, 'request_id': 'build-2', 'x': 6})
        self.assertEqual(stale.status_code, 409)
        restored = self.req('/undo', {'revision': built['revision']})
        self.assertEqual(restored['balance'], 12)
        self.assertEqual(restored['world'], original['world'])
        self.assertFalse(restored['can_undo'])
        self.assertEqual(self.req(child=2)['world']['tiles'], original['world']['tiles'])

    def test_balance_never_negative(self):
        for i in range(4):
            state = self.req('/build', dict(item='forest', x=i, y=12, revision=i, request_id=f'n{i}'))
        self.assertEqual(state['balance'], 0)
        self.assertEqual(state['level'], 2)
        rejected = self.client.post('/loop/child/world/build', json=dict(item='cabin', x=6, y=5, revision=4, request_id='b'))
        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(self.req()['balance'], 0)
        self.assertEqual(self.client.post('/loop/child/world/build', json=dict(item='pond', x=99, y=1, revision=4, request_id='c')).status_code, 422)

    def test_unlocks_follow_prosperity(self):
        state = self.req()
        self.assertEqual((state['level'], state['prosperity'], state['builds']), (1, 0, 0))
        locked = self.client.post('/loop/child/world/build', json=dict(item='cabin', x=5, y=5, revision=0, request_id='l'))
        self.assertEqual(locked.status_code, 409)
        self.assertIn('小小据点', locked.json()['detail'])
        start = datetime.now().astimezone()
        for i in range(2):
            with patch('app.child_world.now', return_value=start + timedelta(minutes=30 * i)): self.req('/away', {})
            with patch('app.child_world.now', return_value=start + timedelta(minutes=30 * i + 1)): self.req('/return', {})
        state = self.req()
        self.assertEqual((state['level'], state['prosperity']), (2, 4))
        built = self.req('/build', dict(item='cabin', x=5, y=5, revision=state['revision'], request_id='c'))
        self.assertEqual(built['builds'], 1)
        undone = self.req('/undo', {'revision': built['revision']})
        self.assertEqual((undone['builds'], undone['balance']), (0, 12))

    def test_build_shapes_heights_like_renderer(self):
        # heights is vertex-indexed as heights[x][y]; the renderer and explorer read it that way.
        state = self.req('/build', dict(item='hill', x=12, y=2, revision=0, request_id='h'))
        heights = state['world']['heights']
        self.assertEqual([heights[x][y] for x in (12, 13) for y in (2, 3)], [3, 3, 3, 3])
        self.assertEqual(heights[3][13], 0)

    def test_away_survives_reload_and_settles_once_without_task_reward(self):
        start = datetime.now().astimezone()
        with patch('app.child_world.now', return_value=start):
            state = self.req('/away', {'destination': 'river'})
            self.assertEqual(self.req()['away'], state['away'])
            self.assertEqual(self.req('/away', {'destination': 'forest'})['away'], state['away'])
        with patch('app.child_world.now', return_value=start + timedelta(minutes=20)):
            state = self.req('/return', {})
            self.assertEqual(len(state['journal']), 3)
            self.assertEqual(state['away_seconds'], 1200)
            self.assertEqual(state['balance'], 12)
            self.assertEqual(state['journeys'], 1)
            self.assertEqual(self.req('/return', {})['journal'], state['journal'])
        self.assertEqual(self.req(child=2)['journal'], [])

    def test_short_or_reversed_clock_cannot_make_stories(self):
        start = datetime.now().astimezone()
        with patch('app.child_world.now', return_value=start): self.req('/away', {})
        with patch('app.child_world.now', return_value=start - timedelta(minutes=10)):
            state = self.req('/return', {})
        self.assertEqual(state['away_seconds'], 0)
        self.assertEqual(state['journal'], [])

    def test_unknown_or_non_child_id_returns_404(self):
        from app.storage import db
        repository.upsert_user(9, '测试家长', 'adult')
        for child in (99, 9):
            response = self.client.get('/loop/child/world', headers={'X-EyeEye-Child': str(child)})
            self.assertEqual(response.status_code, 404, response.text)
        with db.connection() as conn:
            self.assertEqual(conn.execute('SELECT user_id FROM child_worlds').fetchall(), [])

    def test_reward_cap_and_new_day(self):
        from app.storage import loop_repo
        day = datetime.now().astimezone()
        for i in range(8):
            loop_repo.log_action(1, None, None, f'family:{i}', 'family', '测试行动', 'self', day.date().isoformat())
        state = self.req()
        self.assertEqual(state['earned_today'], 30)
        self.assertEqual(state['balance'], 42)
        self.assertEqual(self.req()['balance'], 42)
        with patch('app.child_world.now', return_value=day + timedelta(days=1)):
            state = self.req()
            self.assertEqual(state['earned_today'], 0)
            self.assertEqual(state['balance'], 42)


if __name__ == '__main__': unittest.main()
