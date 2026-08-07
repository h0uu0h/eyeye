"""Framework-free decorator registry for agent tools."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ToolDefinition:
    name: str
    description: str
    parameters: dict[str, Any]
    function: Callable[..., Any]


_TOOLS: dict[str, ToolDefinition] = {}


def tool(
    *, name: str, description: str, parameters: dict[str, Any]
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    def decorator(function: Callable[..., Any]) -> Callable[..., Any]:
        if name in _TOOLS:
            raise ValueError(f"Tool already registered: {name}")
        _TOOLS[name] = ToolDefinition(name, description, parameters, function)
        return function

    return decorator


def get_tool_schemas() -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": definition.name,
                "description": definition.description,
                "parameters": definition.parameters,
            },
        }
        for definition in _TOOLS.values()
    ]


def dispatch(name: str, args: dict[str, Any]) -> Any:
    definition = _TOOLS.get(name)
    if definition is None:
        raise ValueError(f"Unknown tool: {name}")
    result = definition.function(**args)
    json.dumps(result, ensure_ascii=False)
    return result
