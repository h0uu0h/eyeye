"""Evidence-aware local corpus search tool."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from app import config
from app.knowledge.memory_store import MemoryStore


_STORE = MemoryStore(config.CORPUS_DIR)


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
