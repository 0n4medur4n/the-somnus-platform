"""Check one caregiver answer against the question the engine is serving."""

from __future__ import annotations

import math
import re
from typing import Any

from morpheo.domain.identifying_data import FREE_TEXT_MAX_LENGTH, find_identifying_data
from morpheo.kids.artifact import Question

_CLOCK = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
ABSENCES = frozenset({"unknown", "not_observed", "declined"})


def parse_answer(question: Question, value: Any, absence: str | None) -> tuple[str, Any] | str:
    """``(status, value)`` or an error code. Unknown is never stored as no."""
    if absence is not None:
        if absence not in ABSENCES or value is not None:
            return "invalid_value"
        return absence, None
    if question.kind == "bool":
        if not isinstance(value, bool):
            return "invalid_value"
        return "known", value
    if question.kind in {"int", "min"}:
        return _int(question, value)
    if question.kind == "number":
        return _number(value)
    if question.kind == "clock":
        if not isinstance(value, str) or _CLOCK.fullmatch(value) is None:
            return "invalid_value"
        return "known", value
    if question.kind == "enum":
        if not isinstance(value, str) or value not in question.options:
            return "invalid_value"
        return "known", value
    if question.kind == "text":
        return _text(value)
    return "invalid_value"


def _int(question: Question, value: Any) -> tuple[str, Any] | str:
    if isinstance(value, bool) or not isinstance(value, int):
        return "invalid_value"
    if question.minimum is not None and value < question.minimum:
        return "invalid_value"
    if question.maximum is not None and value > question.maximum:
        return "invalid_value"
    return "known", value


def _number(value: Any) -> tuple[str, Any] | str:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return "invalid_value"
    if not math.isfinite(float(value)) or float(value) < 0:
        return "invalid_value"
    return "known", value


def _text(value: Any) -> tuple[str, Any] | str:
    if not isinstance(value, str):
        return "invalid_value"
    text = value.strip()
    if not text or len(text) > FREE_TEXT_MAX_LENGTH:
        return "invalid_value"
    if find_identifying_data(text):
        return "identifying_data"
    return "known", text
