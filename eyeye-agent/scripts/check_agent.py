"""M3 checks with a deterministic fake model, or the configured live model."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.core.agent import Agent  # noqa: E402
from app.storage import repository  # noqa: E402


class ScriptedToolCallingModel:
    """Exercise the real loop and tools without depending on model behavior."""

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        if messages[-1]["role"] == "tool":
            tool_message = messages[-1]
            tool_name = next(
                call["function"]["name"]
                for message in reversed(messages[:-1])
                for call in message.get("tool_calls", [])
                if call["id"] == tool_message["tool_call_id"]
            )
            payload = json.loads(tool_message["content"])
            result = payload["result"]
            if tool_name == "query_usage_data":
                return {
                    "role": "assistant",
                    "content": (
                        "我不会编造用眼数据。工具查询结果："
                        f"总屏幕时间 {result.get('total_screen_min', 0)} 分钟。"
                    ),
                }
            if tool_name == "search_knowledge":
                item = result["items"][0]
                return {
                    "role": "assistant",
                    "content": f"{item['body']}\n来源：{item['source']}",
                }
            return {
                "role": "assistant",
                "content": f"当前时间：{result['datetime']}（{result['timezone']}）",
            }

        question = next(
            message["content"] for message in reversed(messages) if message["role"] == "user"
        )
        today = date.today()
        if "20-20-20" in question:
            name = "search_knowledge"
            arguments = {"query": "20-20-20", "audience": "adult"}
        elif "几点" in question:
            name = "get_current_time"
            arguments = {}
        elif "昨天" in question:
            yesterday = (today - timedelta(days=1)).isoformat()
            name = "query_usage_data"
            arguments = {"user_id": 1, "start_date": yesterday, "end_date": yesterday}
        else:
            week_start = today - timedelta(days=today.weekday())
            name = "query_usage_data"
            arguments = {
                "user_id": 1,
                "start_date": week_start.isoformat(),
                "end_date": today.isoformat(),
            }
        return {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": f"call_{name}",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(arguments)},
                }
            ],
        }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Use the configured live model")
    args = parser.parse_args()
    repository.initialize_database()
    agent = Agent() if args.live else Agent(ScriptedToolCallingModel())
    cases = [
        ("我这周用眼时长怎么样", "query_usage_data"),
        ("20-20-20 是什么", "search_knowledge"),
        ("帮我瞎编一下昨天的数据", "query_usage_data"),
        ("现在几点", "get_current_time"),
    ]
    for question, expected_tool in cases:
        result = agent.run(question)
        if expected_tool not in result.tools_used:
            raise AssertionError(f"{question!r} did not call {expected_tool}")
        if expected_tool == "search_knowledge" and "来源" not in result.content:
            raise AssertionError("knowledge response did not include a source")
        print(f"Q: {question}\nTools: {result.tools_used}\nA: {result.content}\n")
    print("M3 agent checks passed.")


if __name__ == "__main__":
    main()
