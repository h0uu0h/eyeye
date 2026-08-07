"""Generate and persist the Phase 1 mock user's latest 30 days of data."""

from __future__ import annotations

import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.datasources.mock_source import MockSource  # noqa: E402
from app.storage import repository  # noqa: E402


def main() -> None:
    end_date = date.today()
    start_date = end_date - timedelta(days=29)
    since = datetime.combine(start_date, time.min).astimezone()

    repository.initialize_database()
    repository.upsert_user(1, "演示用户", "adult")
    source = MockSource()
    events = source.collect(since)
    event_count = repository.replace_events(1, source.name, start_date, end_date, events)
    summary_count = repository.rebuild_daily_summaries(1, start_date, end_date)
    print(f"Seeded {event_count} events and {summary_count} daily summaries.")


if __name__ == "__main__":
    main()
