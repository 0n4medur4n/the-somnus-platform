"""Check one caregiver answer against the question the engine is serving."""

from __future__ import annotations

import math
import re
from typing import Any

from morpheo.domain.identifying_data import FREE_TEXT_MAX_LENGTH, find_identifying_data
from morpheo.kids.artifact import Question, UiField

_CLOCK = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
ABSENCES = frozenset({"unknown", "not_observed", "declined"})


def parse_answer(
    question: Question, value: Any, absence: str | None, *, dynamic_options: tuple[str, ...] = ()
) -> tuple[str, Any] | str:
    """``(status, value)`` or an error code. Unknown is never stored as no."""
    if absence is not None:
        allowed = question.ui.allowed_statuses if question.ui else ABSENCES
        if absence == "known" or absence not in allowed or value is not None:
            return "invalid_value"
        return absence, None
    if question.kind == "bool":
        if not isinstance(value, bool):
            return "invalid_value"
        return "known", value
    if question.kind in {"int", "min"}:
        return _int(question, value)
    if question.kind == "number":
        return _number(value, question)
    if question.kind == "clock":
        if not isinstance(value, str) or _CLOCK.fullmatch(value) is None:
            return "invalid_value"
        return "known", value
    if question.kind == "enum":
        if not isinstance(value, str) or value not in question.options:
            return "invalid_value"
        return "known", value
    if question.kind == "text":
        limit = question.ui.max_length if question.ui else None
        return parse_text(value, limit or FREE_TEXT_MAX_LENGTH)
    if question.kind == "multi_select":
        return _select_many(question, value, dynamic_options)
    if question.kind == "object" and question.ui:
        return _group(question.ui.fields, value)
    return "invalid_value"


def _int(question: Question, value: Any) -> tuple[str, Any] | str:
    if isinstance(value, bool) or not isinstance(value, int):
        return "invalid_value"
    if question.minimum is not None and value < question.minimum:
        return "invalid_value"
    if question.maximum is not None and value > question.maximum:
        return "invalid_value"
    return "known", value


def _number(value: Any, question: Question) -> tuple[str, Any] | str:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return "invalid_value"
    try:
        numeric = float(value)
    except OverflowError:
        return "invalid_value"
    if not math.isfinite(numeric) or numeric < 0:
        return "invalid_value"
    if question.ui and question.ui.step:
        steps = numeric / question.ui.step
        if not math.isfinite(steps) or not math.isclose(
            steps, round(steps), rel_tol=0, abs_tol=1e-8
        ):
            return "invalid_value"
    return "known", value


def parse_text(value: Any, limit: int) -> tuple[str, Any] | str:
    if not isinstance(value, str):
        return "invalid_value"
    text = value.strip()
    if not text or len(text) > limit:
        return "invalid_value"
    if find_identifying_data(text):
        return "identifying_data"
    return "known", text


def _select_many(question: Question, value: Any, dynamic: tuple[str, ...]) -> tuple[str, Any] | str:
    ui = question.ui
    if ui is None or not isinstance(value, list) or not value:
        return "invalid_value"
    options = dynamic if ui.options_from else tuple(option.value for option in ui.options)
    if any(not isinstance(item, str) or item not in options for item in value):
        return "invalid_value"
    if len(set(value)) != len(value) or (ui.max_selected and len(value) > ui.max_selected):
        return "invalid_value"
    if len(value) > 1 and any(option.exclusive and option.value in value for option in ui.options):
        return "invalid_value"
    return "known", value


def _group(fields: list[UiField], value: Any) -> tuple[str, Any] | str:
    if not isinstance(value, dict) or not value or set(value) - {field.id for field in fields}:
        return "invalid_value"
    clean: dict[str, Any] = {}
    for field in fields:
        if field.id not in value:
            if field.required:
                return "invalid_value"
            continue
        item = value[field.id]
        if not isinstance(item, dict) or set(item) != {"status", "value"}:
            return "invalid_value"
        status, raw = item["status"], item["value"]
        if status not in field.allowed_statuses:
            return "invalid_value"
        if status == "known":
            parsed = _field_value(field, raw)
            if isinstance(parsed, str):
                return parsed
            raw = parsed[1]
        elif raw is not None:
            return "invalid_value"
        clean[field.id] = {"status": status, "value": raw}
    return "known", clean


def _field_value(field: UiField, raw: Any) -> tuple[str, Any] | str:
    if field.component == "textarea":
        return parse_text(raw, field.max_length or FREE_TEXT_MAX_LENGTH)
    if field.component == "time":
        return ("known", raw) if isinstance(raw, str) and _CLOCK.fullmatch(raw) else "invalid_value"
    if (
        not isinstance(raw, dict)
        or set(raw) != {"quantity", "unit"}
        or type(raw["quantity"]) is not int
        or raw["quantity"] < (field.min or 0)
        or raw["unit"] not in field.units
    ):
        return "invalid_value"
    return "known", raw
