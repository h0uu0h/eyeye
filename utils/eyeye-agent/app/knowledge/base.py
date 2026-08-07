"""Stable knowledge-store contract."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass(frozen=True)
class KnowledgeItem:
    id: str
    title: str
    body: str
    audience: str
    evidence_level: str
    category: str
    source: str
    updated: str


class KnowledgeStore(ABC):
    @abstractmethod
    def search(
        self,
        query: str,
        audience: str,
        evidence_level: str | None = None,
    ) -> list[KnowledgeItem]:
        """Return up to five matching knowledge items."""
