"""Deterministic mock eye-usage source for the Phase 1 demo."""

from __future__ import annotations

import random
from datetime import date, datetime, time, timedelta

from app.datasources.base import DataSource, EyeUsageEvent


class MockSource(DataSource):
    name = "mock"

    def __init__(self, seed: int = 20250805) -> None:
        self._seed = seed

    @staticmethod
    def _split_minutes(
        rng: random.Random, total: int, count: int, has_long_session: bool
    ) -> list[int]:
        minimum = 20
        durations: list[int] = []
        if has_long_session:
            upper = min(180, total - minimum * (count - 1))
            durations.append(rng.randint(min(120, upper), upper))
            count -= 1
            total -= durations[0]

        if count:
            spare = total - minimum * count
            weights = [rng.random() + 0.25 for _ in range(count)]
            weight_sum = sum(weights)
            extras = [int(spare * weight / weight_sum) for weight in weights]
            extras[-1] += spare - sum(extras)
            durations.extend(minimum + extra for extra in extras)

        rng.shuffle(durations)
        return durations

    def collect(self, since: datetime) -> list[EyeUsageEvent]:
        rng = random.Random(self._seed)
        today = date.today()
        current = since.date()
        events: list[EyeUsageEvent] = []
        apps = ["浏览器", "编辑器", "视频会议", "文档", "社交应用", "视频"]

        while current <= today:
            weekday = current.weekday() < 5
            total_minutes = rng.randint(360, 600) if weekday else rng.randint(180, 360)
            session_count = rng.randint(5, 9) if weekday else rng.randint(3, 6)
            can_fit_long = total_minutes >= 120 + 20 * (session_count - 1)
            has_long_session = can_fit_long and rng.random() < 0.35
            durations = self._split_minutes(
                rng, total_minutes, session_count, has_long_session
            )
            has_late_session = rng.random() < 0.2
            cursor = datetime.combine(
                current, time(hour=8 if weekday else 10, minute=rng.randint(0, 30))
            ).astimezone()

            for index, duration in enumerate(durations):
                if has_late_session and index == len(durations) - 1:
                    cursor = datetime.combine(current, time(hour=23, minute=10)).astimezone()
                ended_at = cursor + timedelta(minutes=duration)
                events.append(
                    EyeUsageEvent(
                        source=self.name,
                        event_type="screen_session",
                        started_at=cursor,
                        ended_at=ended_at,
                        app_name=rng.choice(apps),
                        meta={"generated": True},
                    )
                )
                cursor = ended_at + timedelta(minutes=rng.randint(10, 45))

            current += timedelta(days=1)

        return events
