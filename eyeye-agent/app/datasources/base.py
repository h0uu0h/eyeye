"""Stable data-source contract and unified event model."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class EyeUsageEvent:
    source: str
    event_type: str
    started_at: datetime
    ended_at: datetime
    app_name: str | None = None
    meta: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.ended_at <= self.started_at:
            raise ValueError("ended_at must be later than started_at")


class DataSource(ABC):
    name: str

    @abstractmethod
    def collect(self, since: datetime) -> list[EyeUsageEvent]:
        """Return normalized events collected since the given timestamp."""
