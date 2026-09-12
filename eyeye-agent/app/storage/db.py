"""SQLite connection and schema initialization."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager

from app import config


SCHEMA = """
CREATE TABLE IF NOT EXISTS child_worlds (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    state JSON NOT NULL
);
CREATE TABLE IF NOT EXISTS child_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    age INTEGER NOT NULL CHECK(age BETWEEN 1 AND 18),
    relationship TEXT NOT NULL,
    permissions JSON NOT NULL DEFAULT '[]',
    bound INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS family_members (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('caregiver','viewer')),
    status TEXT NOT NULL CHECK(status IN ('invited','active','revoked')),
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rechecks (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    appointment_id INTEGER NOT NULL UNIQUE REFERENCES appointments(id),
    package_id INTEGER NOT NULL UNIQUE REFERENCES visit_packages(id),
    record_id INTEGER NOT NULL REFERENCES medical_records(id),
    plan_id INTEGER REFERENCES doctor_plans(id),
    attended_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('waiting','completed'))
);
CREATE TABLE IF NOT EXISTS partner_sessions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    action_id TEXT NOT NULL,
    action_text TEXT NOT NULL,
    action_date TEXT NOT NULL,
    reminder TEXT NOT NULL CHECK(reminder IN ('light','voice','watch')),
    state TEXT NOT NULL CHECK(state IN ('offered','snoozed','active','completed','cancelled')),
    due_at TEXT,
    negotiated INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_one_active
ON partner_sessions(user_id) WHERE state IN ('offered','snoozed','active');
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    audience TEXT NOT NULL CHECK(audience IN ('doctor','parent','child')),
    title TEXT NOT NULL,
    runtime_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS conversation_runtime_sessions (
    conversation_id TEXT NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_conversation_runtime_sessions_conversation
ON conversation_runtime_sessions(conversation_id);

INSERT OR IGNORE INTO conversation_runtime_sessions
    (conversation_id, session_id, created_at)
SELECT id, runtime_session_id, updated_at
FROM conversations
WHERE runtime_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS conversation_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content TEXT NOT NULL,
    steps JSON NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_conversation
ON conversation_messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    audience TEXT NOT NULL CHECK(audience IN ('adult','child')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS eye_usage_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    source TEXT NOT NULL,
    event_type TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    app_name TEXT,
    meta JSON
);

CREATE INDEX IF NOT EXISTS idx_eye_usage_user_started
ON eye_usage_events(user_id, started_at);

CREATE TABLE IF NOT EXISTS daily_summary (
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    total_screen_min INTEGER NOT NULL,
    longest_session_min INTEGER NOT NULL,
    session_count INTEGER NOT NULL,
    top_apps JSON,
    PRIMARY KEY (user_id, date)
);

-- 主闭环：病历与检查资料。医院系统接入是适配器，MVP 用 hospital_mock 顶。
CREATE TABLE IF NOT EXISTS medical_records (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    record_date TEXT NOT NULL,
    record_type TEXT NOT NULL,
    source TEXT NOT NULL,
    data JSON NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_medical_records_user_date
ON medical_records(user_id, record_date);

-- 儿童感受表达。手表/硬件接入是适配器，MVP 由儿童端页面与 watch_mock 写入。
CREATE TABLE IF NOT EXISTS feelings_log (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    felt_at TEXT NOT NULL,
    feeling TEXT NOT NULL,
    source TEXT NOT NULL
);

-- 特殊表现候选事件：观察聚合的结果，单次候选不对外。
CREATE TABLE IF NOT EXISTS candidate_events (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    observed_days INTEGER NOT NULL,
    covered_min INTEGER NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','confirmed','dismissed')),
    created_at TEXT NOT NULL
);

-- 关注事项：家长确认后才存在；状态不是风险等级。
CREATE TABLE IF NOT EXISTS concerns (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    description TEXT,
    origin TEXT NOT NULL CHECK(origin IN ('parent','system_event')),
    status TEXT NOT NULL DEFAULT 'observing'
        CHECK(status IN ('observing','professional','archived')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS concern_timeline (
    id INTEGER PRIMARY KEY,
    concern_id INTEGER NOT NULL REFERENCES concerns(id) ON DELETE CASCADE,
    happened_at TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_concern_timeline_concern
ON concern_timeline(concern_id, happened_at);

CREATE TABLE IF NOT EXISTS concern_event_links (
    concern_id INTEGER NOT NULL REFERENCES concerns(id) ON DELETE CASCADE,
    event_id INTEGER NOT NULL REFERENCES candidate_events(id),
    PRIMARY KEY (concern_id, event_id)
);

CREATE TABLE IF NOT EXISTS concern_prompt_links (
    concern_id INTEGER NOT NULL REFERENCES concerns(id) ON DELETE CASCADE,
    prompt_id INTEGER NOT NULL REFERENCES check_prompts(id),
    PRIMARY KEY (concern_id, prompt_id)
);

-- 专业检查提示：只能由版本化固定规则触发，记录规则版本与触发事实。
CREATE TABLE IF NOT EXISTS check_prompts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    rule_id TEXT NOT NULL,
    rule_version TEXT NOT NULL,
    triggered_at TEXT NOT NULL,
    facts JSON NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','acknowledged'))
);

-- 就诊资料包：家长侧生成，医生侧消费同一份数据。
CREATE TABLE IF NOT EXISTS visit_packages (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    concern_id INTEGER REFERENCES concerns(id),
    created_at TEXT NOT NULL,
    summary JSON NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','replied'))
);

-- 原型预约：真实医院排班接口待接入，先保留资料包关联与可取消状态闭环。
CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    package_id INTEGER REFERENCES visit_packages(id),
    doctor_name TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked' CHECK(status IN ('booked','cancelled','completed')),
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_appointments_user_starts
ON appointments(user_id, starts_at, id);

-- 管理计划：医生录一次，三层呈现（医生记录 / 家长执行事项 / 儿童适龄行动）。
-- 阶段切换只发生在这里：stage 由医生提交时确认。
CREATE TABLE IF NOT EXISTS doctor_plans (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    package_id INTEGER REFERENCES visit_packages(id),
    created_at TEXT NOT NULL,
    stage TEXT NOT NULL CHECK(stage IN ('prevention','risk_watch','myopia_control')),
    doctor_record TEXT NOT NULL,
    parent_actions JSON NOT NULL,
    child_actions JSON NOT NULL,
    review_at TEXT
);

-- 儿童行动完成记录：区分自主等级，回流到家长趋势与医生下一次摘要。
CREATE TABLE IF NOT EXISTS action_log (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    plan_id INTEGER REFERENCES doctor_plans(id),
    family_plan_item_id INTEGER REFERENCES family_plan_items(id),
    action_id TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('doctor','family','default')),
    action_text TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    completion_date TEXT NOT NULL,
    autonomy TEXT NOT NULL CHECK(autonomy IN ('self','prompted','invited','negotiated'))
);

-- 家庭行动计划：家长自行制定的亲子护眼行为（户外等），与医生计划并行，
-- 不需要医生确认；儿童端与医生计划行动合并展示，完成同样写 action_log。
CREATE TABLE IF NOT EXISTS family_plan_items (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    cadence TEXT NOT NULL DEFAULT 'daily' CHECK(cadence IN ('daily','weekend')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

-- 儿童当日任务安排：儿童自选的顺序与延后，只影响呈现，不改变任务本身。
CREATE TABLE IF NOT EXISTS child_day_plans (
    user_id INTEGER NOT NULL REFERENCES users(id),
    plan_date TEXT NOT NULL,
    arrangement JSON NOT NULL,
    PRIMARY KEY (user_id, plan_date)
);

-- 儿童周回顾：观察节点上儿童配合的简短主观回顾（阶段二起）。
-- 回答是主观表达，不做医学判断；每周一份，按周一日期去重。
CREATE TABLE IF NOT EXISTS child_reviews (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    week_start TEXT NOT NULL,
    answers JSON NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, week_start)
);
"""


@contextmanager
def connection() -> Iterator[sqlite3.Connection]:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    database = sqlite3.connect(config.DATABASE_PATH)
    database.row_factory = sqlite3.Row
    database.execute("PRAGMA foreign_keys = ON")
    database.execute("PRAGMA busy_timeout = 5000")
    try:
        yield database
    finally:
        database.close()


def initialize() -> None:
    with connection() as database:
        database.executescript(SCHEMA)
        concern_columns = {row["name"] for row in database.execute("PRAGMA table_info(concerns)")}
        if "problem_id" not in concern_columns:
            database.execute("ALTER TABLE concerns ADD COLUMN problem_id TEXT")
        if "observation_enabled" not in concern_columns:
            database.execute("ALTER TABLE concerns ADD COLUMN observation_enabled INTEGER NOT NULL DEFAULT 0 CHECK(observation_enabled IN (0,1))")
        # Migrate action rows created before stable action identities existed.
        # Legacy rows remain readable with NULL identity fields, while all new
        # completions use action_id + local completion_date as their invariant.
        action_columns = {
            str(row["name"])
            for row in database.execute("PRAGMA table_info(action_log)").fetchall()
        }
        action_migrations = {
            "family_plan_item_id": (
                "ALTER TABLE action_log ADD COLUMN family_plan_item_id INTEGER "
                "REFERENCES family_plan_items(id)"
            ),
            "action_id": "ALTER TABLE action_log ADD COLUMN action_id TEXT",
            "origin": "ALTER TABLE action_log ADD COLUMN origin TEXT",
            "completion_date": "ALTER TABLE action_log ADD COLUMN completion_date TEXT",
        }
        for column, statement in action_migrations.items():
            if column not in action_columns:
                database.execute(statement)
        database.execute(
            """
            DELETE FROM action_log
            WHERE action_id IS NOT NULL
              AND completion_date IS NOT NULL
              AND id NOT IN (
                  SELECT MIN(id)
                  FROM action_log
                  WHERE action_id IS NOT NULL AND completion_date IS NOT NULL
                  GROUP BY user_id, action_id, completion_date
              )
            """
        )
        database.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_action_log_one_completion_per_day
            ON action_log(user_id, action_id, completion_date)
            WHERE action_id IS NOT NULL AND completion_date IS NOT NULL
            """
        )
        # Older builds could race while scanning from multiple overview requests.
        # Collapse duplicate windows before enforcing the invariant in SQLite.
        database.execute(
            """
            DELETE FROM candidate_events
            WHERE id IN (
                SELECT id FROM (
                    SELECT id,
                           ROW_NUMBER() OVER (
                               PARTITION BY user_id, kind, window_start, window_end
                               ORDER BY CASE WHEN status = 'pending' THEN 1 ELSE 0 END, id DESC
                           ) AS duplicate_rank
                    FROM candidate_events
                )
                WHERE duplicate_rank > 1
            )
            """
        )
        database.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_candidate_events_unique_window
            ON candidate_events(user_id, kind, window_start, window_end)
            """
        )
        # Live collectors update the current partial event repeatedly. Preserve
        # earlier runs and upsert the same source bucket instead of replacing a day.
        database.execute(
            """
            DELETE FROM eye_usage_events
            WHERE id NOT IN (
                SELECT MAX(id)
                FROM eye_usage_events
                GROUP BY user_id, source, event_type, started_at
            )
            """
        )
        database.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_eye_usage_unique_source_bucket
            ON eye_usage_events(user_id, source, event_type, started_at)
            """
        )
        database.commit()
