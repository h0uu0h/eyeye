"""Live collector: records real Mac screen sessions into the events store.

Usage (from eyeye-agent/, venv active):

    python scripts/track_mac_usage.py [--purge-mock] [--sample-interval 5] [--flush-interval 60]

Runs until Ctrl-C. Every flush interval (and on exit) it idempotently replaces
today's 'mac_tracker' events with everything collected in this run, then
rebuilds daily summaries, so the agent can answer with real data while the
collector is still running. --purge-mock removes mock events for the covered
days so real and mock data don't double-count.
"""

from __future__ import annotations

import argparse
import sys
import time as time_module
from datetime import date, datetime, time, timedelta
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.datasources.mac_tracker import MacTrackerSource  # noqa: E402
from app.storage import repository  # noqa: E402

USER_ID = 1


def flush(source: MacTrackerSource, run_started: datetime, purge_mock: bool) -> int:
    events = source.collect(run_started)
    if not events:
        return 0
    start_day = min(event.started_at.date() for event in events)
    end_day = max(event.ended_at.date() for event in events)
    count = repository.replace_events(USER_ID, source.name, start_day, end_day, events)
    if purge_mock:
        repository.replace_events(USER_ID, "mock", start_day, end_day, [])
    repository.rebuild_daily_summaries(USER_ID, start_day, end_day)
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample-interval", type=float, default=5.0)
    parser.add_argument("--flush-interval", type=float, default=60.0)
    parser.add_argument("--idle-threshold", type=float, default=180.0)
    parser.add_argument(
        "--purge-mock",
        action="store_true",
        help="删除采集覆盖日期内的 mock 事件，避免真实与模拟数据重复计入日汇总",
    )
    args = parser.parse_args()

    repository.initialize_database()
    if repository.get_user(USER_ID) is None:
        repository.upsert_user(USER_ID, "演示用户", "adult")

    today = date.today()
    mock_today = repository.count_events(USER_ID, "mock", today)
    if mock_today and not args.purge_mock:
        print(
            f"提示：今天已有 {mock_today} 条 mock 事件，真实数据会与其叠加计入日汇总；"
            "加 --purge-mock 可清除当天 mock 数据。"
        )

    source = MacTrackerSource(idle_threshold_s=args.idle_threshold)
    run_started = datetime.combine(today, time.min).astimezone() - timedelta(seconds=1)
    last_flush = time_module.monotonic()
    print(f"开始采集（每 {args.sample_interval:.0f}s 采样，每 {args.flush_interval:.0f}s 落库），Ctrl-C 退出。")

    try:
        while True:
            source.sample()
            if time_module.monotonic() - last_flush >= args.flush_interval:
                count = flush(source, run_started, args.purge_mock)
                now_text = datetime.now().astimezone().strftime("%H:%M:%S")
                print(f"[{now_text}] 已落库本次运行的 {count} 条 screen_session 事件")
                last_flush = time_module.monotonic()
            time_module.sleep(args.sample_interval)
    except KeyboardInterrupt:
        count = flush(source, run_started, args.purge_mock)
        print(f"退出：最终落库 {count} 条事件。")


if __name__ == "__main__":
    main()
