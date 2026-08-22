"""Real screen-usage source: samples the frontmost macOS app and system idle time.

Permission-free implementation: frontmost app via `lsappinfo` and idle time via
`ioreg` (neither triggers a TCC prompt). A driver script calls sample() on an
interval; collect() returns the sessions closed (and the open partial session)
since the given timestamp.
"""

from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass
from datetime import datetime, timedelta

from app.datasources.base import DataSource, EyeUsageEvent

_IDLE_RE = re.compile(rb'"HIDIdleTime"\s*=\s*(\d+)')
# `lsappinfo info -only name` 输出形如 "LSDisplayName"="微信"，取等号右侧的值
_NAME_RE = re.compile(r'=\s*"([^"]+)"')

# 连续无输入超过该时长视为离开，会话在最后一次活跃采样处关闭
IDLE_THRESHOLD_S = 180
# 会话内按前台 app 分段；短于该时长的分段并入相邻分段，避免碎片化
MIN_SEGMENT_S = 60


def frontmost_app_name() -> str | None:
    try:
        asn = subprocess.run(
            ["lsappinfo", "front"], capture_output=True, text=True, timeout=5
        ).stdout.strip()
        if not asn:
            return None
        info = subprocess.run(
            ["lsappinfo", "info", "-only", "name", asn],
            capture_output=True, text=True, timeout=5,
        ).stdout
        match = _NAME_RE.search(info)
        return match.group(1) if match else None
    except (subprocess.SubprocessError, OSError):
        return None


def idle_seconds() -> float:
    try:
        out = subprocess.run(
            ["ioreg", "-c", "IOHIDSystem", "-d", "4"],
            capture_output=True, timeout=5,
        ).stdout
        match = _IDLE_RE.search(out)
        return int(match.group(1)) / 1e9 if match else 0.0
    except (subprocess.SubprocessError, OSError):
        return 0.0


@dataclass
class _Sample:
    at: datetime
    app: str


class MacTrackerSource(DataSource):
    name = "mac_tracker"

    def __init__(
        self,
        idle_threshold_s: int = IDLE_THRESHOLD_S,
        min_segment_s: int = MIN_SEGMENT_S,
    ) -> None:
        self.idle_threshold_s = idle_threshold_s
        self.min_segment_s = min_segment_s
        self._session_samples: list[_Sample] = []
        self._completed: list[EyeUsageEvent] = []

    def sample(self, now: datetime | None = None) -> None:
        now = now or datetime.now().astimezone()
        if idle_seconds() >= self.idle_threshold_s:
            self._close_session()
            return
        app = frontmost_app_name()
        if app is None:
            return
        if self._session_samples:
            gap = (now - self._session_samples[-1].at).total_seconds()
            if gap >= self.idle_threshold_s:
                self._close_session()
        self._session_samples.append(_Sample(now, app))

    def _close_session(self) -> None:
        self._completed.extend(self._session_events(partial=False))
        self._session_samples = []

    def _session_events(self, partial: bool) -> list[EyeUsageEvent]:
        samples = self._session_samples
        if len(samples) < 2:
            return []
        # 按前台 app 切分连续采样，过短分段并入前一段
        segments: list[list[_Sample]] = []
        for item in samples:
            if segments and segments[-1][-1].app == item.app:
                segments[-1].append(item)
            else:
                segments.append([item])
        merged: list[list[_Sample]] = []
        for segment in segments:
            length = (segment[-1].at - segment[0].at).total_seconds()
            if merged and length < self.min_segment_s:
                merged[-1].extend(segment)
            else:
                merged.append(segment)

        events = []
        for index, segment in enumerate(merged):
            started, ended = segment[0].at, segment[-1].at
            if index + 1 < len(merged):
                ended = merged[index + 1][0].at
            if ended <= started:
                continue
            apps: dict[str, int] = {}
            for item in segment:
                apps[item.app] = apps.get(item.app, 0) + 1
            dominant = max(apps, key=lambda key: apps[key])
            meta: dict = {"app_samples": apps}
            if partial and index == len(merged) - 1:
                meta["partial"] = True
            events.append(
                EyeUsageEvent(
                    source=self.name,
                    event_type="screen_session",
                    started_at=started,
                    ended_at=ended,
                    app_name=dominant,
                    meta=meta,
                )
            )
        return events

    def collect(self, since: datetime) -> list[EyeUsageEvent]:
        events = [event for event in self._completed if event.ended_at > since]
        events.extend(
            event
            for event in self._session_events(partial=True)
            if event.ended_at > since
        )
        return events
