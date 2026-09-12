"""A child-scoped, local game world. Away time is self-declared, never gaze evidence."""
from contextlib import contextmanager
from datetime import datetime
import json
from typing import Literal
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from app.child_scope import child_id
from app.loop_api import child_today, complete_action, ActionDone
from app.storage import db

router = APIRouter(prefix="/loop/child/world", tags=["child-world"])
SIZE = 14
CATALOG = [
    dict(id="tree", name="小松树", cost=2, kind="forest", variant=0.05, sprite="P01", group="自然", unlock=1),
    dict(id="forest", name="小树林", cost=3, kind="forest", variant=0.95, sprite="P03", group="自然", unlock=1),
    dict(id="field", name="金色麦田", cost=3, kind="field", variant=0.8, sprite="O02", group="自然", unlock=2),
    dict(id="pond", name="一汪池水", cost=3, kind="water", variant=0.8, sprite="T04", group="地形", unlock=1),
    dict(id="hill", name="小山坡", cost=3, kind="hill", variant=0.8, sprite="T03", group="地形", unlock=1),
    dict(id="grass", name="柔软草地", cost=1, kind="grass", variant=0.8, sprite="T01", group="地形", unlock=1),
    dict(id="path", name="散步小路", cost=1, kind="grass", variant=0.3, sprite="O03", group="地形", unlock=1),
    dict(id="cabin", name="林间木屋", cost=6, kind="village", variant=0.4375, sprite="B04", group="小屋", unlock=2),
    dict(id="farm", name="茅草农舍", cost=6, kind="village", variant=0.3125, sprite="B03", group="小屋", unlock=2),
    dict(id="market", name="周末小集市", cost=8, kind="village", variant=0.9375, sprite="B08", group="小屋", unlock=3),
]
# Prosperity grows from builds (+1) and journeys (+2), so resting outside advances the home too.
LEVELS = [(0, "空地营地"), (4, "小小据点"), (10, "溪边村庄"), (18, "热闹村落")]


def prosperity(state):
    return state["builds"] + 2 * state["journeys"]


def level_of(value):
    return max(index + 1 for index, (threshold, _name) in enumerate(LEVELS) if value >= threshold)

def now():
    return datetime.now().astimezone()


def initial_state():
    tiles = []
    for y in range(SIZE):
        for x in range(SIZE):
            water = x < 3 and 3 < y < 11
            forest = (x * 7 + y * 11) % 17 < 3 and (x < 5 or y < 4 or x > 11)
            kind = "water" if water else "forest" if forest else "grass"
            if (x, y) in [(7, 6), (10, 4)]:
                kind = "village"
            if x in (9, 10) and y in (7, 8):
                kind = "field"
            tiles.append(dict(x=x, y=y, kind=kind, variant=((x * 31 + y * 13) % 100) / 100,
                              road=(y == 9 and 4 <= x <= 11) or (x == 6 and 6 <= y <= 9)))
    return dict(version=1, balance=12, reward_day=now().date().isoformat(), rewarded=[], earned_today=0, builds=0,
                world=dict(size=SIZE, seed=824016 + child_id(), settings=dict(elevation=30, forest=35, water=25),
                           # heights is vertex-indexed as heights[x][y], matching the pixel renderer.
                           tiles=tiles, heights=[[0 if x < 4 else 1 if x < 11 else 2 for _ in range(SIZE + 1)] for x in range(SIZE + 1)]),
                away=None, away_seconds=0, journeys=0, journal=[], undo=None, revision=0, last_build_id=None)


@contextmanager
def transaction():
    # Serializes reward/build/return requests, including requests from two windows.
    with db.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        # Never silently create a world for an id that is not a known child (README promises 404).
        owner = conn.execute("SELECT audience FROM users WHERE id=?", (child_id(),)).fetchone()
        if owner is None or owner["audience"] != "child":
            raise HTTPException(404, "儿童档案不存在，请先在我的家庭中建档")
        row = conn.execute("SELECT state FROM child_worlds WHERE user_id=?", (child_id(),)).fetchone()
        state = json.loads(row["state"]) if row else initial_state()
        state.setdefault("builds", 0)
        state.setdefault("challenges", [])
        day = now().date().isoformat()
        if state["reward_day"] != day:
            state.update(reward_day=day, rewarded=[], earned_today=0, challenges=[])
        rows = conn.execute("SELECT action_id FROM action_log WHERE user_id=? AND completion_date=? ORDER BY id", (child_id(), day)).fetchall()
        for action in rows:
            if action["action_id"] not in state["rewarded"]:
                reward = min(6, 30 - state["earned_today"])
                state["balance"] += reward
                state["earned_today"] += reward
                state["rewarded"].append(action["action_id"])
        yield state
        conn.execute("INSERT INTO child_worlds VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET state=excluded.state",
                     (child_id(), json.dumps(state, ensure_ascii=False)))
        conn.commit()


def public(state):
    score = prosperity(state)
    level = level_of(score)
    return {**{k: v for k, v in state.items() if k not in ("rewarded", "undo", "last_build_id")},
            "can_undo": state["undo"] is not None, "catalog": CATALOG, "daily_cap": 30, "task_reward": 6,
            "prosperity": score, "level": level, "level_name": LEVELS[level - 1][1],
            "next_level_at": LEVELS[level][0] if level < len(LEVELS) else None,
            "sensing": "self_reported", "today": child_today()}


@router.get("")
def get_world():
    with transaction() as state:
        pass
    return public(state)


@router.post("/task")
def task(payload: ActionDone):
    complete_action(payload)
    return get_world()


class Build(BaseModel):
    item: str = Field(max_length=32)
    x: int = Field(ge=0, lt=SIZE)
    y: int = Field(ge=0, lt=SIZE)
    revision: int = Field(ge=0)
    request_id: str = Field(min_length=1, max_length=64)


@router.post("/build")
def build(payload: Build):
    item = next((i for i in CATALOG if i["id"] == payload.item), None)
    if item is None:
        raise HTTPException(422, "这个物品还没有准备好")
    with transaction() as state:
        if state["last_build_id"] != payload.request_id:
            if state["away"]:
                raise HTTPException(409, "小伙伴还在旅行，回来后再建造吧")
            if state["revision"] != payload.revision:
                raise HTTPException(409, "小世界有了变化，请刷新后再放置")
            if level_of(prosperity(state)) < item["unlock"]:
                threshold, name = LEVELS[item["unlock"] - 1]
                raise HTTPException(409, f"「{item['name']}」要等家园成长到「{name}」才能建造，再攒 {threshold - prosperity(state)} 点繁荣就到啦")
            if state["balance"] < item["cost"]:
                raise HTTPException(409, "建造点还不够，先去完成一个日常小任务吧")
            world = state["world"]
            tile = world["tiles"][payload.y * SIZE + payload.x]
            if tile["kind"] == item["kind"] and tile["variant"] == item["variant"] and tile["road"] == (item["id"] == "path"):
                raise HTTPException(409, "这里已经有这个物品啦，换一块地试试")
            state["undo"] = dict(world=json.loads(json.dumps(world)), cost=item["cost"])
            tile.update(kind=item["kind"], variant=item["variant"], road=item["id"] == "path")
            if item["id"] in ("pond", "hill", "cabin", "farm", "market"):
                height = 0 if item["id"] == "pond" else min(3, world["heights"][payload.x][payload.y] + (item["id"] == "hill"))
                for x in (payload.x, payload.x + 1):
                    for y in (payload.y, payload.y + 1):
                        world["heights"][x][y] = height
            state["balance"] -= item["cost"]
            state["builds"] += 1
            state["revision"] += 1
            state["last_build_id"] = payload.request_id
    return public(state)


class Revision(BaseModel):
    revision: int = Field(ge=0)


@router.post("/undo")
def undo(payload: Revision):
    with transaction() as state:
        if state["away"] or state["revision"] != payload.revision or state["undo"] is None:
            raise HTTPException(409, "这一步已经不能撤销，请刷新小世界")
        state["world"] = state["undo"]["world"]
        state["balance"] += state["undo"]["cost"]
        state["builds"] = max(0, state["builds"] - 1)
        state["undo"] = None
        state["revision"] += 1
        state["last_build_id"] = None
    return public(state)


# Knowledge challenges: a tiny once-per-day reward so understanding "why" feeds the same loop as tasks.
CHALLENGES = {"lookfar": 2, "distance": 2}


class Challenge(BaseModel):
    challenge_id: str = Field(min_length=1, max_length=64)


@router.post("/challenge")
def challenge(payload: Challenge):
    if payload.challenge_id not in CHALLENGES:
        raise HTTPException(422, "这个挑战还没有准备好")
    with transaction() as state:
        repeat = payload.challenge_id in state["challenges"]
        reward = 0
        if not repeat:
            reward = min(CHALLENGES[payload.challenge_id], 30 - state["earned_today"])
            state["balance"] += reward
            state["earned_today"] += reward
            state["challenges"].append(payload.challenge_id)
    return {**public(state), "challenge_reward": reward, "challenge_repeat": repeat}


class Journey(BaseModel):
    destination: Literal["forest", "river", "village"] = "forest"


@router.post("/away")
def away(payload: Journey):
    with transaction() as state:
        if state["away"] is None:
            state["away"] = dict(started_at=now().isoformat(), destination=payload.destination)
            state["undo"] = None
    return public(state)


@router.post("/return")
def return_home():
    with transaction() as state:
        if state["away"]:
            seconds = max(0, min(8 * 3600, int((now() - datetime.fromisoformat(state["away"]["started_at"])).total_seconds())))
            destination = state["away"]["destination"]
            stories = {
                "forest": [("在松树下听风", "小伙伴沿着林间小路散步，把松针沙沙的声音记在了手账里。"), ("遇见一只松鼠", "小松鼠抱着松果跑过树根，带小伙伴发现了一处安静的树荫。"), ("森林里的野餐", "小伙伴在林间铺好野餐垫，给你留了一个看云的位置。")],
                "river": [("跟着小溪散步", "小伙伴沿着水边走，捡到一颗圆圆的小石头。"), ("看见一群小鱼", "几条小鱼从桥下游过，小伙伴画下了水面的波纹。"), ("河岸的晚风", "小伙伴找到了一个能看见远山的地方，坐下来听水声。")],
                "village": [("和邻居打招呼", "小伙伴走过你的小屋，向路过的邻居挥了挥手。"), ("帮忙照看麦田", "邻居教小伙伴辨认麦穗，金色的小田又热闹了一点。"), ("小小分享会", "村里的朋友聚在一起，交换了今天在外面发现的新鲜事。")],
            }
            count = sum(seconds >= threshold for threshold in (60, 300, 900))
            for index in range(count):
                title, text = stories[destination][index]
                state["journal"].insert(0, dict(id=f"{state['journeys']}:{index}", title=title, text=text,
                                               at=now().isoformat(), destination=destination))
            state["away_seconds"] += seconds
            state["journeys"] += 1
            state["away"] = None
            state["revision"] += 1
    return public(state)
