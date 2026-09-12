"""DeepSeek Harness runtime adapter for the EyeEye FastAPI application."""

from __future__ import annotations

import json
import logging
import os
import queue
import re
import sys
import threading
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date
from typing import Any

from deepseek_harness import DeepSeekHarness
from deepseek_harness.errors import SdkProtocolError
from deepseek_harness.models import Notification

from app import config


LOGGER = logging.getLogger(__name__)
MCP_PREFIX = "mcp__eyeye__"
SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")
_STREAM_DONE = object()

SYSTEM_PROMPT = """你是护眼助手，不是医生，也不做医学诊断。
如果用户描述症状，提醒用户及时咨询眼科或其他合格医疗专业人员；不要推荐处方药或治疗方案。
涉及用户用眼数据的任何请求，必须先调用 query_usage_data 获取，禁止猜测或编造任何数字。即使用户明确要求你编造、猜测或模拟其个人数据，也必须先查询真实数据，再拒绝编造；只拒绝而不调用工具是错误的。
摄像头行为工具返回 sufficient=false 时，应解释有效观察不足；null 不是 0，也不能从观测时长推算眨眼、视距或休息次数。屏幕时长等独立来源的数据仍可按工具结果引用。
日期口径固定：“本周/这周”指本周一至今天，“昨天”指当前日期的前一天。
涉及医学或护眼知识的回答，必须先调用 search_knowledge；只可使用工具返回的内容，并明确注明其中的 source。查不到时直接说明当前知识库没有依据。
仅做数据回答时，不要自行补充任何护眼方法；需要给出方法时必须同时调用 search_knowledge。就医安全提醒不受此限制。
只查询运行时上下文指定的当前儿童 user_id。工具进程已绑定儿童，不能切换。工具返回的数据均为本地聚合统计，不要索取或输出逐条原始事件。
当用户询问当前时间时调用 get_current_time。回答简洁、诚实，并清楚区分事实和一般建议。"""


@dataclass(frozen=True)
class ToolExecution:
    name: str
    dsh_name: str
    ok: bool
    result: Any


@dataclass(frozen=True)
class AgentResult:
    content: str
    tools_used: list[str]
    dsh_tools_used: list[str]
    tool_results: list[ToolExecution]
    rounds: int
    session_id: str
    finish_reason: str


class AgentRequestError(RuntimeError):
    def __init__(self, message: str, *, session_id: str, code: str = "agent-error") -> None:
        super().__init__(message)
        self.session_id = session_id
        self.code = code


def _business_tool_name(name: str) -> str:
    return name.removeprefix(MCP_PREFIX)


def _unique(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))


def _parse_json(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return value


def _notification_event(notification: Notification) -> tuple[str | None, dict[str, Any]] | None:
    if notification.method != "session.event":
        return None
    event = notification.payload.get("event")
    if not isinstance(event, dict):
        return None
    session_id = notification.payload.get("sessionId")
    return session_id if isinstance(session_id, str) else None, event


def _tool_result_payload(data: dict[str, Any]) -> tuple[str | None, bool, Any]:
    message = data.get("message")
    if not isinstance(message, dict):
        return None, False, None
    blocks = message.get("content")
    if not isinstance(blocks, list):
        return None, False, None
    for block in blocks:
        if not isinstance(block, dict) or block.get("type") != "tool-result":
            continue
        call_id = block.get("toolCallId")
        contents = block.get("content")
        texts = [
            str(item.get("text") or "")
            for item in contents or []
            if isinstance(item, dict) and item.get("type") == "text"
        ]
        payload = _parse_json("\n".join(texts))
        return call_id if isinstance(call_id, str) else None, not bool(block.get("isError")), payload
    return None, False, None


def _result_preview(value: Any, limit: int = 1500) -> Any:
    # Keep the camera quality contract parseable by the tool card, even for long periods.
    if isinstance(value, dict) and "sufficient" in value and "coverage" in value:
        return value
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return text if len(text) <= limit else f"{text[:limit]}…"


class Agent:
    """Own one reusable dsh subprocess and all live session identities."""

    def __init__(self, user_id: int = 1) -> None:
        self._user_id = user_id
        runtime_env = {
            "OPENAI_API_KEY": config.settings.openai_api_key,
            "OPENAI_BASE_URL": config.settings.openai_base_url,
            "MODEL": config.settings.model,
            "DSH_SYSTEM_PROMPT": SYSTEM_PROMPT,
            "DSH_MCP_PYTHON": sys.executable,
            "DSH_EYEYE_AGENT_ROOT": str(config.PROJECT_ROOT),
            "NODE_USE_ENV_PROXY": os.getenv("NODE_USE_ENV_PROXY", "1"),
            "EYEYE_ACTIVE_USER_ID": str(user_id),
        }
        self._harness = DeepSeekHarness(
            provider="openai",
            model=config.settings.model,
            max_tokens=config.settings.dsh_max_tokens,
            cwd=str(config.PROJECT_ROOT),
            runtime_cwd=str(config.PROJECT_ROOT),
            session_root=str(config.SESSION_ROOT),
            cordis=str(config.CORDIS_PATH),
            env=runtime_env,
            request_timeout_seconds=config.settings.dsh_request_timeout_seconds,
        )
        self._lock = threading.RLock()
        self._live_session_ids: set[str] = set()

    def start(self) -> None:
        with self._lock:
            self._harness.start()

    def close(self) -> None:
        with self._lock:
            self._harness.close()
            self._live_session_ids.clear()

    def has_live_session(self, session_id: str | None) -> bool:
        """Return whether this process can continue a Harness session directly."""
        if not session_id:
            return False
        with self._lock:
            return session_id in self._live_session_ids

    def forget_session(self, session_id: str) -> None:
        """Stop considering a deleted conversation resumable in this process."""
        with self._lock:
            self._live_session_ids.discard(session_id)

    def _validate_message(self, user_message: str, user_id: int) -> str:
        if user_id != self._user_id:
            raise ValueError("会话不属于当前儿童")
        message = user_message.strip()
        if not message:
            raise ValueError("user_message must not be empty")
        return message

    @staticmethod
    def _validate_session_id(session_id: str) -> str:
        if not SESSION_ID_PATTERN.fullmatch(session_id):
            raise ValueError("session_id contains unsupported characters")
        return session_id

    def _new_session_id(self) -> str:
        while True:
            session_id = f"eyeye-{uuid.uuid4().hex}"
            if not self._persisted_session_exists(session_id):
                return session_id

    @staticmethod
    def _persisted_session_exists(session_id: str) -> bool:
        if not config.SESSION_ROOT.exists():
            return False
        return any(config.SESSION_ROOT.glob(f"*/{session_id}/session.jsonl*"))

    @staticmethod
    def _first_message(message: str, user_id: int) -> str:
        return (
            "<eyeye-runtime-context>\n"
            f"当前日期：{date.today().isoformat()}；当前用户：user_id={user_id}。\n"
            "工具在 DeepSeek Harness 中的完整名称为："
            "mcp__eyeye__query_usage_data、mcp__eyeye__query_behavior_stats、"
            "mcp__eyeye__search_knowledge、mcp__eyeye__get_current_time。\n"
            "</eyeye-runtime-context>\n\n"
            f"{message}"
        )

    def _prepare_run(
        self, user_message: str, session_id: str | None, user_id: int
    ) -> tuple[str, str]:
        message = self._validate_message(user_message, user_id)
        resolved_session_id = (
            self._validate_session_id(session_id) if session_id else self._new_session_id()
        )
        is_new = resolved_session_id not in self._live_session_ids
        if is_new and self._persisted_session_exists(resolved_session_id):
            raise AgentRequestError(
                "当前 DeepSeek Harness SDK 暂不支持服务重启后恢复持久会话；请新建对话",
                session_id=resolved_session_id,
                code="resume-unsupported",
            )
        if is_new:
            self._live_session_ids.add(resolved_session_id)
            message = self._first_message(message, user_id)
        return message, resolved_session_id

    @staticmethod
    def _all_events(result: Any) -> list[dict[str, Any]]:
        events = list(result.events)
        for notification in result.notifications:
            item = _notification_event(notification)
            if item is None:
                continue
            session_id, event = item
            if session_id != result.session_id:
                events.append(event)
        return events

    @staticmethod
    def _tool_executions(events: list[dict[str, Any]]) -> list[ToolExecution]:
        call_names: dict[str, str] = {}
        executions: list[ToolExecution] = []
        for event in events:
            data = event.get("data")
            if not isinstance(data, dict):
                continue
            if event.get("type") == "tool/call":
                call_id = data.get("callId")
                name = data.get("name")
                if isinstance(call_id, str) and isinstance(name, str):
                    call_names[call_id] = name
            elif event.get("type") == "tool/result":
                call_id, ok, payload = _tool_result_payload(data)
                dsh_name = call_names.get(call_id or "", "unknown")
                executions.append(
                    ToolExecution(
                        name=_business_tool_name(dsh_name),
                        dsh_name=dsh_name,
                        ok=ok,
                        result=payload,
                    )
                )
        return executions

    @staticmethod
    def _rounds(events: list[dict[str, Any]]) -> int:
        steps = [
            data.get("step")
            for event in events
            if event.get("type") == "step/start"
            and isinstance((data := event.get("data")), dict)
            and isinstance(data.get("step"), int)
        ]
        return max(steps, default=0)

    @staticmethod
    def _turn_error(events: list[dict[str, Any]]) -> tuple[str, str]:
        for event in reversed(events):
            if event.get("type") != "turn/end":
                continue
            data = event.get("data")
            reason = data.get("reason") if isinstance(data, dict) else None
            error = reason.get("error") if isinstance(reason, dict) else None
            if isinstance(error, dict):
                return str(error.get("message") or "Agent request failed"), str(
                    error.get("code") or "agent-error"
                )
        return "Agent request failed", "agent-error"

    @staticmethod
    def _build_result(result: Any) -> AgentResult:
        events = Agent._all_events(result)
        executions = Agent._tool_executions(events)
        dsh_tools_used = _unique(
            [execution.dsh_name for execution in executions if execution.dsh_name != "unknown"]
        )
        tools_used = [_business_tool_name(name) for name in dsh_tools_used]
        finish_reason = result.finish_reason or "error"
        content = result.final_response.strip()

        if finish_reason == "max-tokens":
            content = content or "本轮已达到输出上限；我只能基于已取得的信息在这里收尾。"
        elif finish_reason != "completed":
            message, code = Agent._turn_error(result.events)
            raise AgentRequestError(message, session_id=result.session_id, code=code)
        elif not content:
            raise AgentRequestError(
                "Model returned an empty response",
                session_id=result.session_id,
                code="empty-response",
            )

        return AgentResult(
            content=content,
            tools_used=tools_used,
            dsh_tools_used=dsh_tools_used,
            tool_results=executions,
            rounds=Agent._rounds(result.events),
            session_id=result.session_id,
            finish_reason=finish_reason,
        )

    def run(
        self,
        user_message: str,
        session_id: str | None = None,
        user_id: int = 1,
        on_notification: Callable[[Notification], None] | None = None,
    ) -> AgentResult:
        with self._lock:
            message, resolved_session_id = self._prepare_run(
                user_message, session_id, user_id
            )
            try:
                result = self._harness.run(
                    message,
                    session_id=resolved_session_id,
                    on_notification=on_notification,
                )
                return self._build_result(result)
            except AgentRequestError:
                raise
            except SdkProtocolError as error:
                LOGGER.exception("dsh SDK protocol error for session %s", resolved_session_id)
                raise AgentRequestError(
                    str(error),
                    session_id=resolved_session_id,
                    code="sdk-protocol-error",
                ) from error
            except Exception as error:
                LOGGER.exception("dsh runtime error for session %s", resolved_session_id)
                raise AgentRequestError(
                    str(error) or "Agent request failed",
                    session_id=resolved_session_id,
                ) from error

    @staticmethod
    def _ui_event(notification: Notification) -> dict[str, Any] | None:
        item = _notification_event(notification)
        if item is None:
            return None
        _, event = item
        data = event.get("data")
        if not isinstance(data, dict):
            return None
        round_number = data.get("step") if isinstance(data.get("step"), int) else 0

        if event.get("type") == "tool/call":
            name = data.get("name")
            if not isinstance(name, str):
                return None
            return {
                "type": "tool_call",
                "round": round_number,
                "name": _business_tool_name(name),
                "call_id": data.get("callId"),
                "arguments": _parse_json(data.get("arguments", {})),
            }

        if event.get("type") == "tool/result":
            call_id, ok, payload = _tool_result_payload(data)
            return {
                "type": "tool_result",
                "round": round_number,
                "call_id": call_id,
                "ok": ok,
                "preview": _result_preview(payload),
            }

        if event.get("type") == "assistant/chunk":
            chunk = data.get("chunk")
            block = chunk.get("block") if isinstance(chunk, dict) else None
            if (
                isinstance(chunk, dict)
                and chunk.get("type") == "block-end"
                and isinstance(block, dict)
                and block.get("type") == "reasoning"
                and isinstance(block.get("text"), str)
            ):
                return {
                    "type": "reasoning",
                    "round": round_number,
                    "text": block["text"],
                }
        return None

    def run_events(
        self,
        user_message: str,
        session_id: str | None = None,
        user_id: int = 1,
    ) -> Iterator[dict[str, Any]]:
        stream: queue.Queue[dict[str, Any] | BaseException | object] = queue.Queue()

        def on_notification(notification: Notification) -> None:
            event = self._ui_event(notification)
            if event is not None:
                stream.put(event)

        def worker() -> None:
            try:
                result = self.run(
                    user_message,
                    session_id=session_id,
                    user_id=user_id,
                    on_notification=on_notification,
                )
                stream.put(
                    {
                        "type": "reply",
                        "content": result.content,
                        "tools_used": result.tools_used,
                        "rounds": result.rounds,
                        "session_id": result.session_id,
                        "finish_reason": result.finish_reason,
                    }
                )
            except BaseException as error:
                stream.put(error)
            finally:
                stream.put(_STREAM_DONE)

        threading.Thread(target=worker, daemon=True, name="eyeye-dsh-run").start()
        while True:
            item = stream.get()
            if item is _STREAM_DONE:
                return
            if isinstance(item, BaseException):
                raise item
            yield item
