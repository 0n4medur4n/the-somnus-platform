from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import pytest

from morpheo.kids.diary_v06 import KidsDiaryError, parse_diary_day, review_diary


def _night() -> dict[str, Any]:
    return {
        "local_date": "2026-12-17",
        "timezone": "UTC",
        "day_type": "school",
        "bed": "2026-12-16T20:50:00Z",
        "attempt": "2026-12-16T21:00:00Z",
        "onset": "2026-12-16T21:30:00Z",
        "final_wake": "2026-12-17T07:30:00Z",
        "rise": "2026-12-17T07:35:00Z",
        "wake_intervals": [{"start": "2026-12-17T02:10:00Z", "end": "2026-12-17T02:35:00Z"}],
        "nap_intervals": [{"start": "2026-12-17T14:00:00Z", "end": "2026-12-17T14:30:00Z"}],
    }


def test_diary_tracks_per_metric_coverage_and_assigns_night_to_wake_date() -> None:
    full = parse_diary_day(_night())
    partial = parse_diary_day(
        {
            "local_date": "2026-12-18",
            "timezone": "UTC",
            "day_type": "free",
            "nap_intervals": [],
        }
    )
    assert full.local_date == date(2026, 12, 17)
    assert full.night_minutes == 575
    assert full.total_minutes == 605
    review = review_diary([full, partial])
    assert review.valid_days == 1
    assert review.night.observed_days == 1
    assert review.naps.observed_days == 2
    assert review.naps.median_minutes == 15
    assert review.naps.free_mean_minutes == 0


def test_diary_uses_elapsed_time_when_the_clock_changes_in_madrid() -> None:
    record = parse_diary_day(
        {
            "local_date": "2026-10-25",
            "timezone": "Europe/Madrid",
            "day_type": "free",
            "onset": "2026-10-24T22:30:00+02:00",
            "final_wake": "2026-10-25T06:30:00+01:00",
            "wake_intervals": [
                {"start": "2026-10-25T02:15:00+02:00", "end": "2026-10-25T02:15:00+01:00"},
            ],
            "nap_intervals": [],
        }
    )
    assert record.night_minutes == 480
    assert record.total_minutes == 480


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [
        ("local_date", "2026-12-18", "wake_date"),
        ("timezone", "Unknown/Zone", "date_or_timezone"),
        ("rise", "2026-12-17T07:20:00Z", "order"),
        ("rise", "2026-12-17T08:35:00+01:00", "offset"),
        ("rise", "07:35", "clock"),
        (
            "nap_intervals",
            [{"start": "2026-12-17T06:00:00Z", "end": "2026-12-17T06:15:00Z"}],
            "nap_overlaps_night",
        ),
        (
            "wake_intervals",
            [
                {"start": "2026-12-17T06:00:00Z", "end": "2026-12-17T06:15:00Z"},
                {"start": "2026-12-17T06:10:00Z", "end": "2026-12-17T06:20:00Z"},
            ],
            "overlap",
        ),
    ],
)
def test_diary_refuses_inconsistent_rows(field: str, value: Any, code: str) -> None:
    with pytest.raises(KidsDiaryError, match=code):
        parse_diary_day({**_night(), field: value})


def test_diary_completion_bands() -> None:
    start = date(2026, 12, 1)
    days = [
        parse_diary_day(
            {
                "local_date": (start + timedelta(days=index)).isoformat(),
                "timezone": "UTC",
                "day_type": "school",
                "onset": f"2026-11-{30:02d}T21:00:00Z"
                if not index
                else f"2026-12-{index:02d}T21:00:00Z",
                "final_wake": f"2026-12-{index + 1:02d}T07:00:00Z",
                "nap_intervals": [],
                "wake_intervals": [],
            }
        )
        for index in range(15)
    ]
    assert review_diary(days[:6]).status == "incomplete"
    assert review_diary(days[:7]).status == "provisional"
    assert review_diary(days).status == "complete"
    with pytest.raises(KidsDiaryError, match="duplicate_date"):
        review_diary([days[0], days[0]])
