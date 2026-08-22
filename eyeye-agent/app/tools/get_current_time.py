"""B1 extensibility demonstration: this file alone adds a new tool."""

from __future__ import annotations

from datetime import datetime

def get_current_time() -> dict[str, str]:
    now = datetime.now().astimezone()
    return {
        "datetime": now.isoformat(timespec="seconds"),
        "timezone": str(now.tzinfo),
    }
