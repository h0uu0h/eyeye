"""儿童手表 / 智能硬件数据接入的适配器接口。

确认架构里儿童端载体是手表/智能硬件：户外时长、感受表达等来自设备端。
真实设备接入前，MockWatchAdapter 生成可复现的演示数据。

边界：无可信传感来源时不得生成「已完成户外 X 分钟」——mock 数据只在
演示模式下写入，且 source 恒为 watch_mock，界面必须据此标注。
"""

from __future__ import annotations

import random
from abc import ABC, abstractmethod
from datetime import date, datetime, time, timedelta
from typing import Any

from app.datasources.base import EyeUsageEvent


class WatchAdapter(ABC):
    name: str

    @abstractmethod
    def collect_outdoor(self, start: date, end: date) -> list[EyeUsageEvent]:
        """Outdoor sessions as EyeUsageEvent(event_type='outdoor_session')."""

    @abstractmethod
    def collect_feelings(self, start: date, end: date) -> list[dict[str, Any]]:
        """Feelings: {felt_at, feeling}."""


class MockWatchAdapter(WatchAdapter):
    name = "watch_mock"

    def __init__(self, seed: int = 42) -> None:
        self._random = random.Random(seed)

    def collect_outdoor(self, start: date, end: date) -> list[EyeUsageEvent]:
        events: list[EyeUsageEvent] = []
        day = start
        while day <= end:
            # 周末户外多一些，工作日放学后一小段；两成的天没有户外
            if self._random.random() > 0.2:
                minutes = (
                    self._random.randint(60, 150)
                    if day.weekday() >= 5
                    else self._random.randint(20, 60)
                )
                started = datetime.combine(day, time(16, 30)).astimezone()
                events.append(
                    EyeUsageEvent(
                        source=self.name,
                        event_type="outdoor_session",
                        started_at=started,
                        ended_at=started + timedelta(minutes=minutes),
                        app_name=None,
                        meta={"minutes": minutes, "confidence": "mock"},
                    )
                )
            day += timedelta(days=1)
        return events

    def collect_feelings(self, start: date, end: date) -> list[dict[str, Any]]:
        feelings = ["tired", "dry", "blurry", "fine", "fine", "fine"]
        results: list[dict[str, Any]] = []
        day = start
        while day <= end:
            if self._random.random() > 0.6:
                felt_at = datetime.combine(day, time(19, 0)).astimezone().isoformat()
                results.append({"felt_at": felt_at, "feeling": self._random.choice(feelings)})
            day += timedelta(days=1)
        return results


def get_adapter() -> WatchAdapter:
    """真实手表适配器就绪前，固定返回 mock。"""
    return MockWatchAdapter()
