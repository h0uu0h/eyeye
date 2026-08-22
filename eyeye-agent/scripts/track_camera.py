"""Live collector: webcam blink rate / presence / viewing distance into the events store.

Usage (from eyeye-agent/, venv active, vision deps installed):

    python scripts/track_camera.py [--fps 10] [--flush-interval 60] [--duration 0]

Runs until Ctrl-C (or --duration seconds). Every flush interval it idempotently
replaces the covered days' 'camera' events with this run's minute buckets and
screen-break segments. Raw frames never leave the process; only per-minute
aggregates are stored. First run may trigger the macOS camera permission prompt.
"""

from __future__ import annotations

import argparse
import sys
import time as time_module
from datetime import date, datetime, time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.storage import repository  # noqa: E402

USER_ID = 1


def flush(source, run_started: datetime) -> int:
    events = source.collect(run_started)
    if not events:
        return 0
    start_day = min(event.started_at.date() for event in events)
    end_day = max(event.ended_at.date() for event in events)
    return repository.replace_events(USER_ID, source.name, start_day, end_day, events)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fps", type=float, default=10.0)
    parser.add_argument("--flush-interval", type=float, default=60.0)
    parser.add_argument("--duration", type=float, default=0.0, help="运行秒数，0 表示直到 Ctrl-C")
    parser.add_argument("--camera-index", type=int, default=0)
    args = parser.parse_args()

    import cv2  # noqa: E402  # 视觉依赖仅在此脚本使用

    from app.datasources.camera_source import CameraSource  # noqa: E402

    repository.initialize_database()
    if repository.get_user(USER_ID) is None:
        repository.upsert_user(USER_ID, "演示用户", "adult")

    cap = cv2.VideoCapture(args.camera_index)
    if not cap.isOpened():
        print("无法打开摄像头：请检查系统设置里终端的摄像头权限。")
        sys.exit(1)
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

    source = CameraSource(frame_width=640)
    run_started = datetime.combine(date.today(), time.min).astimezone()
    started_monotonic = time_module.monotonic()
    last_flush = started_monotonic
    frame_interval = 1.0 / args.fps
    announced_calibration = False
    print(f"开始采集（约 {args.fps:.0f}fps，每 {args.flush_interval:.0f}s 落库），Ctrl-C 退出。")

    try:
        while True:
            loop_start = time_module.monotonic()
            ok, frame = cap.read()
            if ok:
                source.process(frame)
                if source.calibrated and not announced_calibration:
                    print("眨眼阈值校准完成。")
                    announced_calibration = True
            if time_module.monotonic() - last_flush >= args.flush_interval:
                count = flush(source, run_started)
                now_text = datetime.now().astimezone().strftime("%H:%M:%S")
                print(f"[{now_text}] 已落库本次运行的 {count} 条 camera 事件")
                last_flush = time_module.monotonic()
            if args.duration and time_module.monotonic() - started_monotonic >= args.duration:
                break
            elapsed = time_module.monotonic() - loop_start
            if elapsed < frame_interval:
                time_module.sleep(frame_interval - elapsed)
    except KeyboardInterrupt:
        pass
    finally:
        cap.release()
        count = flush(source, run_started)
        print(f"退出：最终落库 {count} 条事件。")


if __name__ == "__main__":
    main()
