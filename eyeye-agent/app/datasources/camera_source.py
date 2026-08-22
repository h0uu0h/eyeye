"""Webcam behavior source: per-minute blink rate, presence, and estimated
viewing distance, plus screen-break segments (face absent >= 20s).

Evolved from the repo-root blink_detect.py prototype, with two changes: eye
state comes from the EAR geometric measure instead of the CNN model (no
TensorFlow dependency), and the output is normalized EyeUsageEvent rows
instead of Socket.IO pushes. Needs `pip install -r requirements-vision.txt`.

A driver script feeds frames to process(); collect() returns the finished
minute buckets and break segments since the given timestamp. Only aggregates
leave this module — raw frames are never stored.
"""

from __future__ import annotations

import statistics
from datetime import datetime, timedelta
from typing import Any

import numpy as np

from app.datasources.base import DataSource, EyeUsageEvent

# 与原型 blink_detect.py 相同的六点眼部关键点
LEFT_EYE_IDX = [33, 160, 158, 133, 153, 144]
RIGHT_EYE_IDX = [362, 385, 387, 263, 373, 380]
# refine_landmarks=True 时的虹膜横向边缘点（左右虹膜各取水平两端）
RIGHT_IRIS_H = (469, 471)
LEFT_IRIS_H = (474, 476)

IRIS_DIAMETER_CM = 1.17  # 人类虹膜直径个体差异极小（11.7±0.5mm），可作距离标尺
BREAK_THRESHOLD_S = 20.0  # 无人脸持续超过该时长记为一次离屏休息
CALIBRATION_FRAMES = 50


def _ear(points: np.ndarray) -> float:
    """六点 EAR：(|p2-p6| + |p3-p5|) / (2 |p1-p4|)。"""
    vertical = np.linalg.norm(points[1] - points[5]) + np.linalg.norm(points[2] - points[4])
    horizontal = np.linalg.norm(points[0] - points[3])
    return float(vertical / (2.0 * horizontal)) if horizontal > 0 else 0.0


class _MinuteBucket:
    def __init__(self, started_at: datetime) -> None:
        self.started_at = started_at
        self.frames = 0
        self.face_frames = 0
        self.blinks = 0
        self.distances: list[float] = []

    def meta(self) -> dict[str, Any]:
        presence = self.face_frames / self.frames if self.frames else 0.0
        meta: dict[str, Any] = {
            "frames": self.frames,
            "presence_ratio": round(presence, 3),
            "blink_count": self.blinks,
        }
        if self.distances:
            meta["avg_distance_cm"] = round(statistics.fmean(self.distances), 1)
            meta["min_distance_cm"] = round(min(self.distances), 1)
        return meta


class CameraSource(DataSource):
    name = "camera"

    def __init__(self, frame_width: int = 640, hfov_deg: float = 60.0) -> None:
        import mediapipe as mp  # 延迟导入：只有真正采集时才需要视觉依赖

        self._face_mesh = mp.solutions.face_mesh.FaceMesh(
            static_image_mode=False,
            max_num_faces=1,
            refine_landmarks=True,
            min_detection_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        # 焦距(px) = w / (2 tan(HFOV/2))，普通笔记本摄像头 HFOV 约 60°；距离为估算值
        self._focal_px = frame_width / (2.0 * np.tan(np.radians(hfov_deg) / 2.0))

        self._open_ears: list[float] = []
        self._ear_threshold: float | None = None
        self._eye_closed = False
        self._absent_since: datetime | None = None
        self._bucket: _MinuteBucket | None = None
        self._completed: list[EyeUsageEvent] = []

    # ---- 逐帧处理 ----

    def process(self, frame_bgr: np.ndarray, now: datetime | None = None) -> None:
        import cv2

        now = now or datetime.now().astimezone()
        self._roll_bucket(now)
        bucket = self._bucket
        assert bucket is not None
        bucket.frames += 1

        results = self._face_mesh.process(cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB))
        if not results.multi_face_landmarks:
            self._eye_closed = False
            if self._absent_since is None:
                self._absent_since = now
            return

        if self._absent_since is not None:
            self._finish_break(self._absent_since, now, partial=False)
            self._absent_since = None
        bucket.face_frames += 1

        h, w = frame_bgr.shape[:2]
        landmarks = results.multi_face_landmarks[0].landmark
        points = np.array([(lm.x * w, lm.y * h) for lm in landmarks])

        ear = (_ear(points[LEFT_EYE_IDX]) + _ear(points[RIGHT_EYE_IDX])) / 2.0
        threshold = self._calibrated_threshold(ear)
        if threshold is not None:
            closed = ear < threshold
            if self._eye_closed and not closed:
                bucket.blinks += 1  # 闭→开，完成一次眨眼（与原型一致）
            self._eye_closed = closed

        distance = self._estimate_distance(points)
        if distance is not None:
            bucket.distances.append(distance)

    def _calibrated_threshold(self, ear: float) -> float | None:
        if self._ear_threshold is not None:
            return self._ear_threshold
        self._open_ears.append(ear)
        if len(self._open_ears) >= CALIBRATION_FRAMES:
            # 校准期绝大多数帧是睁眼帧，取中位数的 70% 作闭眼阈值
            self._ear_threshold = max(0.12, statistics.median(self._open_ears) * 0.7)
        return None

    def _estimate_distance(self, points: np.ndarray) -> float | None:
        diameters = []
        for a, b in (RIGHT_IRIS_H, LEFT_IRIS_H):
            if a < len(points) and b < len(points):
                diameters.append(float(np.linalg.norm(points[a] - points[b])))
        if not diameters:
            return None
        iris_px = statistics.fmean(diameters)
        if iris_px <= 1.0:
            return None
        distance = IRIS_DIAMETER_CM * self._focal_px / iris_px
        return distance if 10.0 <= distance <= 200.0 else None

    # ---- 事件生成 ----

    def _roll_bucket(self, now: datetime) -> None:
        minute_start = now.replace(second=0, microsecond=0)
        if self._bucket is None:
            self._bucket = _MinuteBucket(minute_start)
            return
        if self._bucket.started_at != minute_start:
            self._finish_bucket(ended_at=self._bucket.started_at + timedelta(minutes=1))
            self._bucket = _MinuteBucket(minute_start)

    def _finish_bucket(self, ended_at: datetime) -> None:
        bucket = self._bucket
        if bucket is None or bucket.frames == 0 or ended_at <= bucket.started_at:
            return
        self._completed.append(
            EyeUsageEvent(
                source=self.name,
                event_type="camera_minute",
                started_at=bucket.started_at,
                ended_at=ended_at,
                meta=bucket.meta(),
            )
        )

    def _finish_break(self, started_at: datetime, ended_at: datetime, partial: bool) -> None:
        if (ended_at - started_at).total_seconds() < BREAK_THRESHOLD_S:
            return
        meta: dict[str, Any] = {"duration_s": round((ended_at - started_at).total_seconds())}
        if partial:
            meta["partial"] = True
        self._completed.append(
            EyeUsageEvent(
                source=self.name,
                event_type="screen_break",
                started_at=started_at,
                ended_at=ended_at,
                meta=meta,
            )
        )

    def collect(self, since: datetime) -> list[EyeUsageEvent]:
        events = [event for event in self._completed if event.ended_at > since]
        now = datetime.now().astimezone()
        bucket = self._bucket
        if bucket is not None and bucket.frames > 0 and now > bucket.started_at:
            meta = bucket.meta()
            meta["partial"] = True
            events.append(
                EyeUsageEvent(
                    source=self.name,
                    event_type="camera_minute",
                    started_at=bucket.started_at,
                    ended_at=now,
                    meta=meta,
                )
            )
        if self._absent_since is not None and now > self._absent_since:
            # 进行中的离屏段也带上（partial），落库对当天是幂等替换
            duration = (now - self._absent_since).total_seconds()
            if duration >= BREAK_THRESHOLD_S:
                events.append(
                    EyeUsageEvent(
                        source=self.name,
                        event_type="screen_break",
                        started_at=self._absent_since,
                        ended_at=now,
                        meta={"duration_s": round(duration), "partial": True},
                    )
                )
        return events

    @property
    def calibrated(self) -> bool:
        return self._ear_threshold is not None
