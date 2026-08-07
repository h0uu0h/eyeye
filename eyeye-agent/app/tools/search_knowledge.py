"""Evidence-aware local corpus search tool."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from app import config
from app.core.registry import tool
from app.knowledge.memory_store import MemoryStore


_STORE = MemoryStore(config.CORPUS_DIR)


@tool(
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
)
def search_knowledge(
    query: str, audience: str, evidence_level: str | None = None
) -> dict[str, Any]:
    items = _STORE.search(query, audience, evidence_level)
    return {
        "query": query,
        "found": bool(items),
        "count": len(items),
        "items": [asdict(item) for item in items],
    }
