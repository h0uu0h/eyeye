"""Stdio MCP server exposing EyeEye's aggregate-only business tools."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from mcp import types
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server

from app.tools.get_current_time import get_current_time
from app.tools.query_behavior_stats import query_behavior_stats
from app.tools.query_usage_data import query_usage_data
from app.tools.search_knowledge import search_knowledge


JsonObject = dict[str, Any]

DATE_RANGE_SCHEMA: JsonObject = {
    "type": "object",
    "properties": {
        "user_id": {"type": "integer", "description": "运行时上下文指定的当前儿童 ID；工具进程绑定该儿童，不可切换"},
        "start_date": {
            "type": "string",
            "format": "date",
            "description": "开始日期 YYYY-MM-DD",
        },
        "end_date": {
            "type": "string",
            "format": "date",
            "description": "结束日期 YYYY-MM-DD",
        },
    },
    "required": ["user_id", "start_date", "end_date"],
    "additionalProperties": False,
}


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    parameters: JsonObject
    function: Callable[..., Any]


TOOL_SPECS: dict[str, ToolSpec] = {
    "query_usage_data": ToolSpec(
        name="query_usage_data",
        description="查询当前用户在指定日期区间的聚合用眼数据；涉及用眼数字时必须调用",
        parameters=DATE_RANGE_SCHEMA,
        function=query_usage_data,
    ),
    "query_behavior_stats": ToolSpec(
        name="query_behavior_stats",
        description=(
            "查询摄像头采集的用眼行为统计（眨眼频率、在屏比例、估算视距、离屏休息次数）；"
            "涉及眨眼、视距、休息等行为数据时必须调用"
        ),
        parameters=DATE_RANGE_SCHEMA,
        function=query_behavior_stats,
    ),
    "search_knowledge": ToolSpec(
        name="search_knowledge",
        description="搜索本地护眼医学知识；医学知识回答必须先调用并引用返回的真实来源",
        parameters={
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "要查找的护眼知识"},
                "audience": {"type": "string", "enum": ["adult", "child"]},
                "evidence_level": {
                    "type": "string",
                    "enum": ["proven", "debated", "disproven"],
                    "description": "可选的证据等级筛选",
                },
            },
            "required": ["query", "audience"],
            "additionalProperties": False,
        },
        function=search_knowledge,
    ),
    "get_current_time": ToolSpec(
        name="get_current_time",
        description="获取服务器当前的本地日期、时间和时区",
        parameters={"type": "object", "properties": {}, "additionalProperties": False},
        function=get_current_time,
    ),
}


def canonical_json_bytes(value: Any) -> bytes:
    """Validate and serialize a tool result using the legacy registry contract."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def call_tool_payload(name: str, arguments: JsonObject) -> Any:
    """Dispatch one explicitly registered tool and enforce JSON serializability."""
    spec = TOOL_SPECS.get(name)
    if spec is None:
        raise ValueError(f"Unknown tool: {name}")
    result = spec.function(**arguments)
    canonical_json_bytes(result)
    return result


server = Server("eyeye", version="0.2.0")


@server.list_tools()
async def list_tools() -> list[types.Tool]:
    annotations = types.ToolAnnotations(
        readOnlyHint=True,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=False,
    )
    return [
        types.Tool(
            name=spec.name,
            description=spec.description,
            inputSchema=spec.parameters,
            annotations=annotations,
        )
        for spec in TOOL_SPECS.values()
    ]


@server.call_tool()
async def call_tool(
    name: str, arguments: JsonObject
) -> tuple[list[types.TextContent], JsonObject]:
    result = await asyncio.to_thread(call_tool_payload, name, arguments)
    if not isinstance(result, dict):
        raise TypeError(f"Tool {name} must return a JSON object")
    content = [
        types.TextContent(
            type="text",
            text=json.dumps(result, ensure_ascii=False, indent=2),
        )
    ]
    return content, result


async def run_server() -> None:
    async with stdio_server() as (read_stream, write_stream):
        await server.run(
            read_stream,
            write_stream,
            server.create_initialization_options(),
        )


def main() -> None:
    asyncio.run(run_server())


if __name__ == "__main__":
    main()
