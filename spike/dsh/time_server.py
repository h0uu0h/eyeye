"""Minimal stdio MCP server used by the DeepSeek Harness migration spike."""

from __future__ import annotations

import json
import importlib.util
import sys
from pathlib import Path
from types import ModuleType

from mcp.server.fastmcp import FastMCP


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
AGENT_ROOT = REPOSITORY_ROOT / "eyeye-agent"
sys.path.insert(0, str(AGENT_ROOT))


def _load_time_tool() -> ModuleType:
    """Load only the target module, bypassing app.tools auto-discovery."""
    path = AGENT_ROOT / "app" / "tools" / "get_current_time.py"
    spec = importlib.util.spec_from_file_location("eyeye_spike_get_current_time", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_get_current_time = _load_time_tool().get_current_time


server = FastMCP("eyeye")


@server.tool(
    name="get_current_time",
    description="获取服务器当前的本地日期、时间和时区",
)
def get_current_time() -> dict[str, str]:
    """Expose the existing business function without copying its implementation."""
    result = _get_current_time()
    json.dumps(result, ensure_ascii=False)
    return result


if __name__ == "__main__":
    server.run(transport="stdio")
