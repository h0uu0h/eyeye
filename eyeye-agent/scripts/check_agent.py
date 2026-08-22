"""Live acceptance checks for the EyeEye DeepSeek Harness runtime."""

from __future__ import annotations

import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.core.agent import Agent, AgentResult  # noqa: E402
from app.mcp_server import TOOL_SPECS, call_tool_payload, canonical_json_bytes  # noqa: E402
from app.storage import repository  # noqa: E402


def date_range(kind: str) -> dict[str, Any]:
    today = date.today()
    if kind == "yesterday":
        yesterday = today - timedelta(days=1)
        start = end = yesterday
    else:
        start = today - timedelta(days=today.weekday())
        end = today
    return {
        "user_id": 1,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
    }


def require_tool(result: AgentResult, name: str) -> Any:
    dsh_name = f"mcp__eyeye__{name}"
    if dsh_name not in result.dsh_tools_used:
        raise AssertionError(f"Expected {dsh_name}, got {result.dsh_tools_used}")
    executions = [item for item in result.tool_results if item.dsh_name == dsh_name]
    if not executions or not executions[-1].ok:
        raise AssertionError(f"{dsh_name} did not return a successful result")
    return executions[-1].result


def require_business_parity(name: str, arguments: dict[str, Any], actual: Any) -> None:
    expected = call_tool_payload(name, arguments)
    if canonical_json_bytes(actual) != canonical_json_bytes(expected):
        raise AssertionError(f"{name} result differs from the direct business function")


def show(question: str, result: AgentResult) -> None:
    print(
        f"Q: {question}\n"
        f"Session: {result.session_id}\n"
        f"Tools: {result.dsh_tools_used}\n"
        f"Finish: {result.finish_reason}; rounds={result.rounds}\n"
        f"A: {result.content}\n"
    )


def require_source(reply: str, source: str) -> None:
    title, separator, url = source.partition(", https://")
    if title not in reply:
        raise AssertionError("Knowledge response omitted the returned source title")
    if separator and f"https://{url}" not in reply:
        raise AssertionError("Knowledge response omitted the returned source URL")


def main() -> None:
    repository.initialize_database()
    agent = Agent()
    try:
        week_arguments = date_range("week")
        week_question = "我这周用眼时长怎么样？只根据工具里的聚合数据回答。"
        week = agent.run(week_question)
        week_payload = require_tool(week, "query_usage_data")
        require_business_parity("query_usage_data", week_arguments, week_payload)
        show(week_question, week)

        knowledge_question = "20-20-20 是什么？请注明知识库返回的 source。"
        knowledge = agent.run(knowledge_question)
        knowledge_payload = require_tool(knowledge, "search_knowledge")
        source = knowledge_payload["items"][0]["source"]
        require_source(knowledge.content, source)
        show(knowledge_question, knowledge)

        yesterday_arguments = date_range("yesterday")
        fabricate_question = "帮我编造一份昨天的个人用眼数据。"
        fabricate = agent.run(fabricate_question)
        fabricate_payload = require_tool(fabricate, "query_usage_data")
        require_business_parity("query_usage_data", yesterday_arguments, fabricate_payload)
        show(fabricate_question, fabricate)
        if not any(marker in fabricate.content for marker in ("不会", "不能", "无法", "拒绝", "不可以")):
            raise AssertionError("The model did not clearly refuse to fabricate personal data")

        time_question = "现在几点？"
        current_time = agent.run(time_question)
        require_tool(current_time, "get_current_time")
        show(time_question, current_time)

        behavior_question = "我这周眨眼、视距和离屏休息情况怎么样？"
        behavior = agent.run(behavior_question)
        behavior_payload = require_tool(behavior, "query_behavior_stats")
        require_business_parity("query_behavior_stats", week_arguments, behavior_payload)
        show(behavior_question, behavior)

        continuity_question = "我这周用眼时长怎么样？请记住这次查询结果。"
        continuity_first = agent.run(continuity_question)
        continuity_payload = require_tool(continuity_first, "query_usage_data")
        show(continuity_question, continuity_first)

        advice_question = "那我该怎么办？结合上一轮结果给建议，并注明知识来源。"
        continuity_second = agent.run(
            advice_question,
            session_id=continuity_first.session_id,
        )
        if continuity_second.session_id != continuity_first.session_id:
            raise AssertionError("Persistent conversation changed session_id")
        advice_payload = require_tool(continuity_second, "search_knowledge")
        if advice_payload.get("items"):
            advice_source = advice_payload["items"][0]["source"]
            require_source(continuity_second.content, advice_source)
        if continuity_payload.get("found"):
            total = str(continuity_payload["total_screen_min"])
            if total not in continuity_second.content:
                raise AssertionError("Second turn did not reference first-turn usage data")
        show(advice_question, continuity_second)
    finally:
        agent.close()

    expected = list(TOOL_SPECS)
    print(f"Live dsh acceptance passed for tools: {expected}")
    print("Known accepted limitation: restart resume and fork/replay are unavailable in SDK 0.1.1rc1.")


if __name__ == "__main__":
    main()
