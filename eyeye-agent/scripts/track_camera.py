"""Live collector: webcam blink rate / presence / viewing distance into the events store.

Usage (from eyeye-agent/, venv active, vision deps installed):

    python scripts/track_camera.py [--fps 10] [--flush-interval 60] [--duration 0]

Runs until Ctrl-C (or --duration seconds). Every flush interval it idempotently
upserts this run's minute buckets and screen-break segments without deleting data
from earlier runs. Raw frames never leave the process; only per-minute aggregates
are stored. First run may trigger the macOS camera permission prompt.
"""

from __future__ import annotations

import argparse
import os
import signal
import sys
import threading
import time as time_module
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.core import camera_status, detect  # noqa: E402
from app.storage import repository  # noqa: E402

USER_ID = 1


def flush(source, run_started: datetime) -> int:
    events = source.collect(run_started)
    if not events:
        return 0
    count = repository.upsert_events(USER_ID, source.name, events)
    detect.scan(USER_ID, source=source.name)
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fps", type=float, default=10.0)
    parser.add_argument("--flush-interval", type=float, default=60.0)
    parser.add_argument("--duration", type=float, default=0.0, help="运行秒数，0 表示直到 Ctrl-C")
    parser.add_argument("--camera-index", type=int, default=int(os.getenv("EYEYE_CAMERA_INDEX", "0")))
    args = parser.parse_args()

    repository.initialize_database()
    if repository.get_user(USER_ID) is None:
        repository.upsert_user(USER_ID, "演示用户", "adult")
    camera_status.write_status("starting", "正在启动摄像头采集。")

    try:
        import cv2  # noqa: E402  # 视觉依赖仅在此脚本使用
        from app.datasources.camera_source import CameraSource  # noqa: E402
    except (ImportError, ModuleNotFoundError) as error:
        message = f"缺少摄像头采集依赖：{error.name or type(error).__name__}。"
        camera_status.write_status("unavailable", message)
        print(message, file=sys.stderr)
        return 2

    cap = cv2.VideoCapture(args.camera_index)
    if not cap.isOpened():
        message = "无法打开摄像头；请检查设备连接和系统摄像头权限。"
        camera_status.write_status("blocked", message)
        print(message, file=sys.stderr)
        return 3
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

    try:
        source = CameraSource(frame_width=640)
    except Exception as error:
        cap.release()
        message = f"摄像头行为模型初始化失败：{error}"
        camera_status.write_status("error", message)
        print(message, file=sys.stderr)
        return 4

    run_started = datetime.now().astimezone()
    started_monotonic = time_module.monotonic()
    last_flush = started_monotonic
    frame_interval = 1.0 / args.fps
    announced_calibration = False
    stop_requested = threading.Event()

    def request_stop(_signum, _frame) -> None:
        stop_requested.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    camera_status.write_status("calibrating", "摄像头已连接，正在校准眨眼识别。")
    print(f"开始采集（约 {args.fps:.0f}fps，每 {args.flush_interval:.0f}s 落库），Ctrl-C 退出。")

    exit_code = 0
    try:
        while not stop_requested.is_set():
            loop_start = time_module.monotonic()
            ok, frame = cap.read()
            if ok:
                source.process(frame)
                if source.calibrated and not announced_calibration:
                    print("眨眼阈值校准完成。")
                    announced_calibration = True
                    camera_status.write_status("collecting", "摄像头正在采集分钟级行为数据。")
            if time_module.monotonic() - last_flush >= args.flush_interval:
                count = flush(source, run_started)
                now_text = datetime.now().astimezone().strftime("%H:%M:%S")
                print(f"[{now_text}] 已落库本次运行的 {count} 条 camera 事件")
                camera_status.write_status(
                    "collecting" if source.calibrated else "calibrating",
                    "摄像头正在采集分钟级行为数据。"
                    if source.calibrated
                    else "摄像头已连接，正在校准眨眼识别。",
                    events_visible=count,
                    last_write_at=datetime.now().astimezone().isoformat(),
                )
                last_flush = time_module.monotonic()
            if args.duration and time_module.monotonic() - started_monotonic >= args.duration:
                break
            elapsed = time_module.monotonic() - loop_start
            if elapsed < frame_interval:
                time_module.sleep(frame_interval - elapsed)
    except KeyboardInterrupt:
        pass
    except Exception as error:
        message = f"摄像头采集异常：{error}"
        camera_status.write_status("error", message)
        print(message, file=sys.stderr)
        exit_code = 5
    finally:
        cap.release()
        try:
            count = flush(source, run_started)
            print(f"退出：最终落库 {count} 条事件。")
        except Exception as error:
            count = 0
            message = f"摄像头采集最终落盘失败：{error}"
            camera_status.write_status("error", message)
            print(message, file=sys.stderr)
            exit_code = 5
    if exit_code:
        return exit_code
    camera_status.write_status(
        "stopped",
        "摄像头采集已停止。",
        events_visible=count,
        last_write_at=datetime.now().astimezone().isoformat(),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
