"""B1 extensibility demonstration: this file alone adds a new tool."""

from __future__ import annotations

from datetime import datetime

from app.core.registry import tool


@tool(
    name="get_current_time",
    description="获取服务器当前的本地日期、时间和时区",
    parameters={"type": "object", "properties": {}, "additionalProperties": False},
)
def get_current_time() -> dict[str, str]:
    now = datetime.now().astimezone()
    return {
        "datetime": now.isoformat(timespec="seconds"),
        "timezone": str(now.tzinfo),
    }
