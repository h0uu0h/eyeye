"""Request-local child selection, also bound to each assistant tool process.

This is local prototype data partitioning, not account authentication.
"""
from contextvars import ContextVar
import os

_selected_child: ContextVar[int] = ContextVar("eyeye_child", default=1)


def child_id() -> int:
    return _selected_child.get()


def validate_tool_child(user_id: int) -> None:
    bound = os.getenv("EYEYE_ACTIVE_USER_ID")
    if user_id < 1 or (bound is not None and user_id != int(bound)):
        raise ValueError("工具只能读取当前儿童的数据")
