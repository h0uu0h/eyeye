"""Small cross-process status contract for the managed camera collector."""

from __future__ import annotations

import json
import os
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from app import config


ACTIVE_STATES = {"starting", "calibrating", "collecting"}
VALID_STATES = ACTIVE_STATES | {
    "blocked",
    "demo",
    "error",
    "not_started",
    "stale",
    "stopped",
    "unavailable",
}
STALE_AFTER = timedelta(minutes=3)


def _path() -> Path:
    return config.DATA_DIR / "camera-status.json"


def write_status(state: str, message: str, **details: Any) -> dict[str, Any]:
    if state not in VALID_STATES:
        raise ValueError(f"unknown camera state: {state}")
    payload = {
        "state": state,
        "message": message,
        "updated_at": datetime.now().astimezone().isoformat(),
        **details,
    }
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)
    return payload


def read_status() -> dict[str, Any]:
    if config.CAMERA_SOURCE == "camera_mock":
        return {
            "state": "demo",
            "message": "当前使用隔离的摄像头演示数据。",
            "updated_at": None,
        }

    path = _path()
    if not path.exists():
        return {
            "state": "not_started",
            "message": "摄像头采集尚未启动。",
            "updated_at": None,
        }
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        updated_at = datetime.fromisoformat(payload["updated_at"])
    except (KeyError, TypeError, ValueError, json.JSONDecodeError, OSError):
        return {
            "state": "error",
            "message": "摄像头采集状态文件无法读取。",
            "updated_at": None,
        }

    if payload.get("state") in ACTIVE_STATES:
        now = datetime.now().astimezone()
        if now - updated_at.astimezone() > STALE_AFTER:
            return {
                **payload,
                "state": "stale",
                "message": "摄像头采集状态已超过 3 分钟未更新，请重新启动 EyeEye。",
            }
    return payload
