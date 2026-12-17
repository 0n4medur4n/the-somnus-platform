"""The protocol's own vectors, plus the rules that keep unknown from becoming no."""

from __future__ import annotations

from typing import Any

import pytest

from morpheo.kids.artifact import KidsArtifactError, kids_artifact, parse
from morpheo.kids.diary import local_night_date, summarize_diary
from morpheo.kids.engine import case_answers, evaluate
from morpheo.kids.eval import SessionEval
from morpheo.kids.interview import next_question

A = kids_artifact()


def _view(patch: dict[str, Any], *, closure: bool = False) -> dict[str, Any]:
    snapshot = evaluate(case_answers(patch, A, closure=closure), A)
    return {
        "instrument": snapshot.instrument,
        "priority": snapshot.priority,
        "routes": list(snapshot.routes),
        "screen": snapshot.screen,
        "fragment": snapshot.fragment,
        "legacy": snapshot.legacy,
        "duration": snapshot.duration,
        "pattern": snapshot.pattern,
        "diary": snapshot.diary,
        "completeness": snapshot.completeness,
        "closure_ids": list(snapshot.closure_ids),
    }


def _expect(view: dict[str, Any], expected: dict[str, Any]) -> None:
    for key, exp in expected.items():
        if key == "routes_include":
            assert set(exp) <= set(view["routes"]), (exp, view["routes"])
            continue
        if key == "expected_ids":
            assert view["closure_ids"] == exp
            continue
        assert view[key] == exp, (key, view[key], exp)


@pytest.mark.parametrize(("patch", "expected"), A.tests, ids=lambda item: str(item)[:40])
def test_protocol_vectors(patch: dict[str, Any], expected: dict[str, Any]) -> None:
    _expect(_view(patch), expected)


@pytest.mark.parametrize("case", A.closure_tests, ids=lambda case: str(case["patch"]))
def test_closure_vectors(case: dict[str, Any]) -> None:
    view = _view(case["patch"], closure=True)
    _expect(view, {"expected_ids": case["expected_ids"], "screen": case["screen"]})


def test_unknown_is_not_false() -> None:
    answers = case_answers({"age": 72, "snore": None}, A)
    value = SessionEval(A, answers).ref("snore")
    assert value.kind == "unknown"
    assert evaluate(answers, A).screen is None


def test_loader_rejects_an_unknown_operator() -> None:
    raw = {"derived": {"screen": ["nope", "snore"]}}
    with pytest.raises(KidsArtifactError):
        parse({**_minimum(), "derived": raw["derived"]}, sha256="abc")


def test_production_flag_stays_off_and_blocks_a_diagnosis() -> None:
    assert A.production_enabled is False
    snapshot = evaluate(case_answers({"danger": True}, A), A)
    assert snapshot.priority == "U0"
    assert snapshot.handoff is None


def test_age_216_hands_off_to_adults() -> None:
    snapshot = evaluate(case_answers({"age": 216}, A), A)
    assert snapshot.instrument == "adult"
    assert snapshot.handoff == "adult"
    assert next_question(case_answers({"age": 216}, A), A) is None


def test_safety_is_asked_at_the_close_not_straight_after_the_age() -> None:
    step = next_question({"age": 40, "guardian": True}, A)
    assert step is not None
    assert step.question_id == "observer"
    seen: list[str] = []
    cursor: dict[str, Any] = {"age": 40, "guardian": True}
    for _ in range(80):
        current = next_question(cursor, A)
        if current is None or current.question_id in {"summary", "confirm"}:
            break
        seen.append(current.question_id)
        cursor[current.question_id] = False
    assert seen.index("observer") < seen.index("danger")
    assert seen.index("today") == seen.index("danger") + 1


def test_infant_schedule_asks_the_environment_before_bisq() -> None:
    answers = {"danger": False, "today": False, "age": 8, "guardian": True}
    step = next_question(answers, A)
    assert step is not None
    assert step.question_id == "observer"


def test_a_positive_bedtime_opens_the_diary_and_not_a_second_snore() -> None:
    seen: list[str] = []
    cursor: dict[str, Any] = {"age": 48, "guardian": True}
    for _ in range(80):
        step = next_question(cursor, A)
        if step is None or step.question_id in {"summary", "confirm"}:
            break
        seen.append(step.question_id)
        cursor[step.question_id] = step.question_id == "bed"
    assert seen.count("snore") == 1
    assert "diary" in seen


def test_danger_stops_the_interview() -> None:
    assert next_question({"danger": True}, A) is None


def test_guardian_refusal_blocks() -> None:
    snapshot = evaluate({"danger": False, "today": False, "age": 30, "guardian": False}, A)
    assert snapshot.blocked == "guardian"
    assert next_question({"danger": False, "today": False, "age": 30, "guardian": False}, A) is None


def test_diary_coverage_bands() -> None:
    def day(index: int, *, kind: str = "school") -> dict[str, Any]:
        return {
            "onset": f"2026-05-{index:02d}T20:00:00+02:00",
            "final_wake": f"2026-05-{index + 1:02d}T07:00:00+02:00",
            "waso_min": 30,
            "nap_min": 0,
            "day_type": kind,
        }

    assert summarize_diary([day(i) for i in range(1, 7)]).status == "incomplete"
    assert summarize_diary([day(i) for i in range(1, 8)]).status == "provisional"
    assert summarize_diary([day(i) for i in range(1, 15)]).status == "provisional"
    full = summarize_diary([day(i, kind="school" if i % 2 else "free") for i in range(1, 16)])
    assert full.status == "complete"
    assert full.valid_days == 15
    assert full.school_mean_min is not None and full.free_mean_min is not None
    broken = summarize_diary([{**day(1), "nap_min": None}])
    assert broken.valid_days == 0
    assert broken.rejected == ("0:missing",)


def test_night_belongs_to_the_local_date_of_the_final_wake() -> None:
    # The offset on the timestamp is the caregiver's clock, not UTC.
    assert str(local_night_date("2026-06-01T23:30:00-04:00")) == "2026-06-01"
    assert str(local_night_date("2026-06-02T00:10:00+02:00")) == "2026-06-02"


def _minimum() -> dict[str, Any]:
    """A tiny protocol used only to prove the loader fails closed."""
    question = {"type": "bool", "prompt": "¿Sí?"}
    return {
        "version": "test",
        "production_enabled": False,
        "questions": {"snore": question, "age": {"type": "int:0:10", "prompt": "Edad"}},
        "groups": {"F0": ["age"], "COMMON": ["snore"]},
        "flow": [
            "F0",
            "L if age < 12",
            "BISQ if age < 30 else BEARS",
            "COMMON",
            "HABITS regardless of screen",
            "EXPAND if screen true",
            "active routes in order",
            "ACTION if applicable",
            "END",
            "resolve",
        ],
        "route_order": [],
        "derived": {"screen": "snore"},
        "priority_first_true": {"U0": "snore"},
        "references": {
            "hours_inclusive": [[0, 10, 8, 10]],
            "p90_columns": ["month", "wakes"],
            "p90": [[6, 1]],
            "duration_proxy": {"enabled": False},
        },
        "messages": {"U0": "Ahora."},
        "gates": {"adult_min_months": 216},
        "closure": {
            "rules": [],
            "immediate_kinds": ["safety"],
            "follow_up_days": 14,
            "max_optional_goals": 2,
            "allow_free_generation": False,
        },
        "tests": [],
        "closure_tests": [],
        "closure_test_base": {},
    }
