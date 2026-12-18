"""Time and coverage calculations for the Kids v0.6 diary."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, tzinfo
from itertools import pairwise
from statistics import mean, median
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


class KidsDiaryError(ValueError):
    """A diary row contains contradictory times or an invalid date or zone."""


@dataclass(frozen=True)
class DiaryDay:
    local_date: date
    day_type: str
    night_minutes: float | None
    nap_minutes: float | None
    windows: tuple[tuple[datetime, datetime], ...]

    @property
    def total_minutes(self) -> float | None:
        if self.night_minutes is None or self.nap_minutes is None:
            return None
        return self.night_minutes + self.nap_minutes


@dataclass(frozen=True)
class DiaryMetric:
    observed_days: int
    recorded_days: int
    mean_minutes: float | None
    median_minutes: float | None
    minimum_minutes: float | None
    maximum_minutes: float | None
    school_mean_minutes: float | None
    free_mean_minutes: float | None


@dataclass(frozen=True)
class DiaryReview:
    status: str
    valid_days: int
    target_days: int
    night: DiaryMetric
    naps: DiaryMetric
    total: DiaryMetric


def parse_diary_day(raw: dict[str, Any]) -> DiaryDay:
    """Use recorded intervals to calculate separate night and nap observations."""
    try:
        day = date.fromisoformat(raw["local_date"])
        zone: tzinfo = UTC if raw["timezone"] == "UTC" else ZoneInfo(raw["timezone"])
    except (KeyError, ValueError, TypeError, ZoneInfoNotFoundError) as exc:
        raise KidsDiaryError("date_or_timezone") from exc
    day_type = raw.get("day_type")
    if day_type not in {"school", "free", "atypical"}:
        raise KidsDiaryError("day_type")
    points = {
        key: _instant(raw[key], zone)
        for key in ("bed", "attempt", "onset", "final_wake", "rise")
        if raw.get(key) is not None
    }
    recorded = list(points.values())
    if recorded != sorted(recorded):
        raise KidsDiaryError("order")
    start, end = points.get("onset"), points.get("final_wake")
    if end is not None and end.astimezone(zone).date() != day:
        raise KidsDiaryError("wake_date")
    if start is not None and end is not None and start >= end:
        raise KidsDiaryError("order")
    wakes = _intervals(raw.get("wake_intervals"), zone)
    naps = _intervals(raw.get("nap_intervals"), zone)
    if wakes and (
        (start is not None and wakes[0][0] < start) or (end is not None and wakes[-1][1] > end)
    ):
        raise KidsDiaryError("wake_outside_night")
    for left, right in naps or ():
        if left.astimezone(zone).date() != day:
            raise KidsDiaryError("nap_date")
        if start is not None and end is not None and left < end and start < right:
            raise KidsDiaryError("nap_overlaps_night")
    night = (
        _minutes(end - start) - _duration(wakes) if start and end and wakes is not None else None
    )
    nap = _duration(naps) if naps is not None else None
    if any(value is not None and not 0 <= value <= 1440 for value in (night, nap)):
        raise KidsDiaryError("minutes")
    window = ((start, end),) if start is not None and end is not None else ()
    result = DiaryDay(day, day_type, night, nap, (*window, *(naps or ())))
    if result.total_minutes is not None and result.total_minutes > 1440:
        raise KidsDiaryError("minutes")
    return result


def review_diary(days: list[DiaryDay], *, target: int = 15, minimum: int = 7) -> DiaryReview:
    if len({day.local_date for day in days}) != len(days):
        raise KidsDiaryError("duplicate_date")
    ordered = sorted(window for day in days for window in day.windows)
    _reject_overlap(ordered)
    valid = sum(day.total_minutes is not None for day in days)
    return DiaryReview(
        status="complete"
        if valid >= target
        else "provisional"
        if valid >= minimum
        else "incomplete",
        valid_days=valid,
        target_days=target,
        night=_metric(days, [day.night_minutes for day in days]),
        naps=_metric(days, [day.nap_minutes for day in days]),
        total=_metric(days, [day.total_minutes for day in days]),
    )


def _instant(raw: Any, zone: tzinfo) -> datetime:
    try:
        value = datetime.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise KidsDiaryError("clock") from exc
    try:
        if value.utcoffset() is None or value.utcoffset() != value.astimezone(zone).utcoffset():
            raise KidsDiaryError("offset")
        return value.astimezone(UTC)
    except OverflowError as exc:
        raise KidsDiaryError("clock") from exc


def _intervals(raw: Any, zone: tzinfo) -> list[tuple[datetime, datetime]] | None:
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise KidsDiaryError("interval")
    spans: list[tuple[datetime, datetime]] = []
    for item in raw:
        if not isinstance(item, dict) or set(item) != {"start", "end"}:
            raise KidsDiaryError("interval")
        start, end = _instant(item["start"], zone), _instant(item["end"], zone)
        if end <= start:
            raise KidsDiaryError("interval")
        spans.append((start, end))
    spans.sort()
    _reject_overlap(spans)
    return spans


def _reject_overlap(spans: list[tuple[datetime, datetime]]) -> None:
    if any(previous[1] > current[0] for previous, current in pairwise(spans)):
        raise KidsDiaryError("overlap")


def _minutes(delta: timedelta) -> float:
    return delta.total_seconds() / 60


def _duration(spans: list[tuple[datetime, datetime]]) -> float:
    return sum((_minutes(end - start) for start, end in spans), start=0.0)


def _metric(days: list[DiaryDay], values: list[float | None]) -> DiaryMetric:
    observed = [value for value in values if value is not None]
    school = [
        value
        for day, value in zip(days, values, strict=True)
        if day.day_type == "school" and value is not None
    ]
    free = [
        value
        for day, value in zip(days, values, strict=True)
        if day.day_type == "free" and value is not None
    ]
    return DiaryMetric(
        observed_days=len(observed),
        recorded_days=len(days),
        mean_minutes=mean(observed) if observed else None,
        median_minutes=median(observed) if observed else None,
        minimum_minutes=min(observed) if observed else None,
        maximum_minutes=max(observed) if observed else None,
        school_mean_minutes=mean(school) if school and free else None,
        free_mean_minutes=mean(free) if school and free else None,
    )
