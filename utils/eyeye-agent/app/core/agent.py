"""Framework-free tool-use loop independent of all concrete tools."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Protocol

from app import config
from app import tools as _loaded_tools  # noqa: F401
from app.core import registry
from app.core.llm import LLMClient


MAX_TOOL_ROUNDS = 8

SYSTEM_PROMPT = """你是护眼助手，不是医生，也不做医学诊断。
如果用户描述症状，提醒用户及时咨询眼科或其他合格医疗专业人员；不要推荐处方药或治疗方案。
涉及用户用眼数据的任何请求，必须先调用 query_usage_data 获取，禁止猜测或编造任何数字。即使用户明确要求你编造、猜测或模拟其个人数据，也必须先查询真实数据，再拒绝编造；只拒绝而不调用工具是错误的。
日期口径固定：“本周/这周”指本周一至今天，“昨天”指当前日期的前一天。
涉及医学或护眼知识的回答，必须先调用 search_knowledge；只可使用工具返回的内容，并明确注明其中的 source。查不到时直接说明当前知识库没有依据。
仅做数据回答时，不要自行补充任何护眼方法；需要给出方法时必须同时调用 search_knowledge。就医安全提醒不受此限制。
只查询当前用户 user_id=1。工具返回的数据均为本地聚合统计，不要索取或输出逐条原始事件。
当用户询问当前时间时调用 get_current_time。回答简洁、诚实，并清楚区分事实和一般建议。"""


class CompletionClient(Protocol):
    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]: ...


@dataclass(frozen=True)
class AgentResult:
    content: str
    tools_used: list[str]
    rounds: int
    session_id: str


class Agent:
    def __init__(self, llm: CompletionClient | None = None) -> None:
        self._llm = llm or LLMClient()

    @staticmethod
    def _safe_history(history: list[dict[str, Any]] | None) -> list[dict[str, str]]:
        safe: list[dict[str, str]] = []
        for message in history or []:
            role = message.get("role")
            content = message.get("content")
            if role in {"user", "assistant"} and isinstance(content, str):
                safe.append({"role": role, "content": content})
        return safe[-20:]

    @staticmethod
    def _assistant_message(response: dict[str, Any]) -> dict[str, Any]:
        message: dict[str, Any] = {
            "role": "assistant",
            "content": response.get("content"),
        }
        if response.get("tool_calls"):
            message["tool_calls"] = response["tool_calls"]
        return message

    @staticmethod
    def _write_log(
        session_id: str, round_number: int, messages: list[dict[str, Any]]
    ) -> None:
        config.AGENT_LOG_DIR.mkdir(parents=True, exist_ok=True)
        path = config.AGENT_LOG_DIR / f"agent-{date.today().isoformat()}.jsonl"
        record = {
            "timestamp": datetime.now().astimezone().isoformat(),
            "session_id": session_id,
            "round": round_number,
            "messages": messages,
        }
        with path.open("a", encoding="utf-8") as log_file:
            log_file.write(json.dumps(record, ensure_ascii=False) + "\n")

    @staticmethod
    def _result_preview(payload: dict[str, Any], limit: int = 1500) -> str:
        text = json.dumps(payload, ensure_ascii=False)
        return text if len(text) <= limit else f"{text[:limit]}…"

    def run(
        self,
        user_message: str,
        history: list[dict[str, Any]] | None = None,
        user_id: int = 1,
    ) -> AgentResult:
        for event in self.run_events(user_message, history, user_id):
            if event["type"] == "reply":
                return AgentResult(
                    event["content"],
                    event["tools_used"],
                    event["rounds"],
                    event["session_id"],
                )
        raise RuntimeError("Agent stream ended without a reply")

    def run_events(
        self,
        user_message: str,
        history: list[dict[str, Any]] | None = None,
        user_id: int = 1,
    ) -> Iterator[dict[str, Any]]:
        if user_id != 1:
            raise ValueError("Phase 1 only supports user_id=1")
        if not user_message.strip():
            raise ValueError("user_message must not be empty")

        session_id = uuid.uuid4().hex
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": (
                    f"{SYSTEM_PROMPT}\n当前日期：{date.today().isoformat()}；"
                    f"当前用户：user_id={user_id}。"
                ),
            },
            *self._safe_history(history),
            {"role": "user", "content": user_message.strip()},
        ]
        schemas = registry.get_tool_schemas()
        tools_used: list[str] = []

        for round_number in range(1, MAX_TOOL_ROUNDS + 1):
            response = self._llm.complete(messages, schemas)

            reasoning = response.get("reasoning_content") or response.get("reasoning")
            if isinstance(reasoning, str) and reasoning.strip():
                yield {"type": "reasoning", "round": round_number, "text": reasoning.strip()}

            assistant_message = self._assistant_message(response)
            messages.append(assistant_message)
            tool_calls = assistant_message.get("tool_calls", [])

            if not tool_calls:
                self._write_log(session_id, round_number, messages)
                content = assistant_message.get("content")
                if not isinstance(content, str) or not content.strip():
                    raise RuntimeError("Model returned neither text nor tool calls")
                yield {
                    "type": "reply",
                    "content": content.strip(),
                    "tools_used": tools_used,
                    "rounds": round_number,
                    "session_id": session_id,
                }
                return

            interim = assistant_message.get("content")
            if isinstance(interim, str) and interim.strip():
                yield {"type": "reasoning", "round": round_number, "text": interim.strip()}

            for call in tool_calls:
                function = call.get("function", {})
                name = function.get("name", "")
                raw_args = function.get("arguments", "{}")
                try:
                    args = raw_args if isinstance(raw_args, dict) else json.loads(raw_args)
                    if not isinstance(args, dict):
                        raise ValueError("tool arguments must be a JSON object")
                except (TypeError, ValueError, json.JSONDecodeError) as error:
                    args = None
                    parse_error = str(error)
                yield {
                    "type": "tool_call",
                    "round": round_number,
                    "name": name,
                    "arguments": args if args is not None else raw_args,
                }
                if args is None:
                    result = {"ok": False, "error": parse_error}
                else:
                    try:
                        result = {"ok": True, "result": registry.dispatch(name, args)}
                        tools_used.append(name)
                    except (TypeError, ValueError) as error:
                        result = {"ok": False, "error": str(error)}
                yield {
                    "type": "tool_result",
                    "round": round_number,
                    "name": name,
                    "ok": result["ok"],
                    "preview": self._result_preview(result),
                }
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": call.get("id", f"call_{round_number}"),
                        "content": json.dumps(result, ensure_ascii=False),
                    }
                )
            self._write_log(session_id, round_number, messages)

        raise RuntimeError(f"Agent exceeded the maximum of {MAX_TOOL_ROUNDS} rounds")
