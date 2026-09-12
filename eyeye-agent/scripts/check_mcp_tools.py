"""Verify explicit MCP schemas and business-result parity for all EyeEye tools."""

from __future__ import annotations

import asyncio
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from mcp import ClientSession, StdioServerParameters  # noqa: E402
from mcp.client.stdio import stdio_client  # noqa: E402

from app.mcp_server import (  # noqa: E402
    TOOL_SPECS,
    call_tool_payload,
    canonical_json_bytes,
)
from app import config  # noqa: E402
from app.storage import repository  # noqa: E402


def cases() -> dict[str, dict[str, Any]]:
    today = date.today()
    week_start = today - timedelta(days=today.weekday())
    dates = {
        "user_id": 1,
        "start_date": week_start.isoformat(),
        "end_date": today.isoformat(),
    }
    return {
        "query_usage_data": dates,
        "query_behavior_stats": dates,
        "search_knowledge": {"query": "20-20-20", "audience": "adult"},
        "get_current_time": {},
    }


def check_in_process() -> None:
    for name, arguments in cases().items():
        spec = TOOL_SPECS[name]
        expected = spec.function(**arguments)
        actual = call_tool_payload(name, arguments)
        if canonical_json_bytes(expected) != canonical_json_bytes(actual):
            raise AssertionError(f"{name} changed its legacy JSON result")


async def check_stdio() -> None:
    parameters = StdioServerParameters(
        command=sys.executable,
        args=["-m", "app.mcp_server"],
        cwd=str(PROJECT_ROOT),
        env={
            "EYEYE_DATA_DIR": str(config.DATA_DIR),
            "EYEYE_DATABASE_PATH": str(config.DATABASE_PATH),
            "EYEYE_CAMERA_SOURCE": config.CAMERA_SOURCE,
        },
    )
    async with stdio_client(parameters) as (read_stream, write_stream):
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            listed = await session.list_tools()
            listed_by_name = {tool.name: tool for tool in listed.tools}
            if list(listed_by_name) != list(TOOL_SPECS):
                raise AssertionError(f"Unexpected MCP tools: {list(listed_by_name)}")

            for name, arguments in cases().items():
                spec = TOOL_SPECS[name]
                if listed_by_name[name].inputSchema != spec.parameters:
                    raise AssertionError(f"{name} input schema changed")
                result = await session.call_tool(name, arguments)
                if result.isError or not isinstance(result.structuredContent, dict):
                    raise AssertionError(f"{name} MCP call failed")
                if name != "get_current_time":
                    direct = call_tool_payload(name, arguments)
                    if canonical_json_bytes(result.structuredContent) != canonical_json_bytes(direct):
                        raise AssertionError(f"{name} MCP result differs from business function")
                elif set(result.structuredContent) != {"datetime", "timezone"}:
                    raise AssertionError("get_current_time result shape changed")


def main() -> None:
    repository.initialize_database()
    check_in_process()
    asyncio.run(check_stdio())
    print("MCP schema and byte-parity checks passed for all four tools.")


if __name__ == "__main__":
    main()
