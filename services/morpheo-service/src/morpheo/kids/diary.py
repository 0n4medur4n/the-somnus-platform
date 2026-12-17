"""The 15-day sleep diary, as arithmetic over what the caregiver wrote down.

A day counts only when onset, final wake, wake time, and naps (including an
explicit zero) are present. Nothing is imputed. The night is dated on the
local date of the final wake.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from typing import Any


@dataclass(frozen=True)
class DiarySummary:
    status: str  # "incomplete" | "provisional" | "complete"
    valid_days: int
    offered_days: int
    mean_night_min: float | None
    median_night_min: float | None
    min_night_min: int | None
    max_night_min: int | None
    school_mean_min: float | None
    free_mean_min: float | None
    rejected: tuple[str, ...]


def summarize_diary(days: list[dict[str, Any]]) -> DiarySummary:
    """Coverage and duration from diary rows. Invalid rows are named, not repaired."""
    rejected: list[str] = []
    valid: list[dict[str, Any]] = []
    for index, day in enumerate(days):
        reason = _invalid(day)
        if reason is not None:
            rejected.append(f"{index}:{reason}")
            continue
        valid.append(day)
    nights = [_night_minutes(day) for day in valid]
    count = len(valid)
    if count >= 15:
        status = "complete"
    elif count >= 7:
        status = "provisional"
    else:
        status = "incomplete"
    school = [_night_minutes(day) for day in valid if day.get("day_type") == "school"]
    free = [_night_minutes(day) for day in valid if day.get("day_type") == "free"]
    return DiarySummary(
        status=status,
        valid_days=count,
        offered_days=len(days),
        mean_night_min=_mean(nights),
        median_night_min=_median(nights),
        min_night_min=min(nights) if nights else None,
        max_night_min=max(nights) if nights else None,
        school_mean_min=_mean(school) if school and free else None,
        free_mean_min=_mean(free) if school and free else None,
        rejected=tuple(rejected),
    )


def local_night_date(final_wake: str) -> date:
    """The local calendar date of the final wake. The offset in the timestamp wins."""
    return _parse(final_wake).date()


def _invalid(day: dict[str, Any]) -> str | None:
    for key in ("onset", "final_wake", "waso_min", "nap_min"):
        if key not in day or day[key] is None:
            return "missing"
    try:
        onset = _parse(str(day["onset"]))
        wake = _parse(str(day["final_wake"]))
    except ValueError:
        return "clock"
    if wake <= onset:
        return "order"
    waso = day["waso_min"]
    nap = day["nap_min"]
    if not isinstance(waso, int) or not isinstance(nap, int) or waso < 0 or nap < 0:
        return "minutes"
    if _night_minutes(day) < 0:
        return "overlap"
    return None


def _night_minutes(day: dict[str, Any]) -> int:
    onset = _parse(str(day["onset"]))
    wake = _parse(str(day["final_wake"]))
    span = int((wake - onset).total_seconds() // 60)
    return span - int(day["waso_min"])


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _mean(values: list[int]) -> float | None:
    if not values:
        return None
    return sum(values) / len(values)


def _median(values: list[int]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return float(ordered[mid])
    return (ordered[mid - 1] + ordered[mid]) / 2
