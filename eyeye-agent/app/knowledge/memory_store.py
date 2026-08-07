"""Tiny keyword-based corpus implementation of KnowledgeStore."""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from app.knowledge.base import KnowledgeItem, KnowledgeStore


EVIDENCE_LEVELS = {"proven", "debated", "disproven"}
REQUIRED_METADATA = {
    "id",
    "title",
    "audience",
    "evidence_level",
    "category",
    "source",
    "updated",
}


def _terms(text: str) -> set[str]:
    normalized = text.lower()
    terms = set(re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)*", normalized))
    chinese = "".join(re.findall(r"[\u4e00-\u9fff]", normalized))
    terms.update(chinese[index : index + 2] for index in range(len(chinese) - 1))
    return terms


class MemoryStore(KnowledgeStore):
    def __init__(self, corpus_dir: Path) -> None:
        self._items = self._load(corpus_dir)

    @staticmethod
    def _load(corpus_dir: Path) -> list[KnowledgeItem]:
        items: list[KnowledgeItem] = []
        for path in sorted(corpus_dir.glob("*.md")):
            text = path.read_text(encoding="utf-8")
            parts = text.split("---", 2)
            if len(parts) != 3 or parts[0].strip():
                raise ValueError(f"Invalid frontmatter in {path.name}")
            metadata = yaml.safe_load(parts[1]) or {}
            missing = REQUIRED_METADATA - metadata.keys()
            if missing:
                raise ValueError(f"Missing metadata in {path.name}: {sorted(missing)}")
            evidence_level = str(metadata["evidence_level"])
            if evidence_level not in EVIDENCE_LEVELS:
                raise ValueError(f"Invalid evidence level in {path.name}")
            items.append(
                KnowledgeItem(
                    id=str(metadata["id"]),
                    title=str(metadata["title"]),
                    body=parts[2].strip(),
                    audience=str(metadata["audience"]),
                    evidence_level=evidence_level,
                    category=str(metadata["category"]),
                    source=str(metadata["source"]),
                    updated=str(metadata["updated"]),
                )
            )
        return items

    def search(
        self,
        query: str,
        audience: str,
        evidence_level: str | None = None,
    ) -> list[KnowledgeItem]:
        if evidence_level is not None and evidence_level not in EVIDENCE_LEVELS:
            raise ValueError("unsupported evidence_level")
        query_terms = _terms(query)
        if not query_terms:
            return []

        ranked: list[tuple[int, KnowledgeItem]] = []
        for item in self._items:
            if item.audience not in {"all", audience}:
                continue
            if evidence_level and item.evidence_level != evidence_level:
                continue
            title_terms = _terms(item.title)
            body_terms = _terms(f"{item.body} {item.category}")
            score = 4 * len(query_terms & title_terms) + len(query_terms & body_terms)
            if score:
                ranked.append((score, item))

        ranked.sort(key=lambda pair: (-pair[0], pair[1].id))
        return [item for _, item in ranked[:5]]
