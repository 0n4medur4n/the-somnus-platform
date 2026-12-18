"""The Kids decision: instrument, screen, routes, priority, and closure.

Pure. The same answers always produce the same snapshot. A model never
contributes a flag, a route, or an urgency.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from morpheo.kids.artifact import ClosureRule, KidsArtifact, kids_artifact
from morpheo.kids.eval import SessionEval, Val

_BRANCH = frozenset({"I", "R", "H", "D", "P", "N", "E", "C", "M"})
_OPTIONAL = frozenset({"goal", "diary", "confirm"})
_KIND_ORDER = {"safety": 0, "info": 1, "route": 2, "habit": 3}


@dataclass(frozen=True)
class Reason:
    rule: str
    question_id: str
    value: Any


@dataclass(frozen=True)
class Snapshot:
    """What the protocol says about one set of answers."""

    version: str
    instrument: str | None
    priority: str | None
    completeness: str
    screen: bool | None
    routes: tuple[str, ...]
    fragment: bool | str | None
    legacy: bool | str | None
    duration: bool | str | None
    pattern: bool | str | None
    diary: str
    reasons: tuple[Reason, ...]
    closure: tuple[ClosureRule, ...]
    missing: tuple[str, ...]
    confirmed: bool
    handoff: str | None
    blocked: str | None
    correction: bool
    normative_review: bool
    criteria: tuple[tuple[str, bool | str | None], ...] = ()

    @property
    def closure_ids(self) -> tuple[str, ...]:
        return tuple(rule.id for rule in self.closure)


def evaluate(
    answers: dict[str, Any],
    artifact: KidsArtifact | None = None,
    context: dict[str, bool] | None = None,
) -> Snapshot:
    """Evaluate ``answers``. Missing keys are unasked. ``None`` is unknown, never no."""
    art = artifact or kids_artifact()
    ev = SessionEval(art, answers, context)
    instrument = ev.instrument()
    if instrument == "adult" and not art.stages:
        return _adult(art)
    priority, reasons = _priority(ev)
    if instrument == "adult" and priority not in {"U0", "U1"}:
        return _adult(art)
    review = _review(ev)
    missing = _missing(ev)
    completeness = "UX" if missing or ev.correction or review or priority is None else "complete"
    if (
        priority is None
        and not missing
        and not ev.correction
        and not review
        and not _priority_unknown(ev)
    ):
        priority = "U4"
        completeness = "complete"
    closure = () if priority in {"U0", "U1"} else _closure(ev)
    return Snapshot(
        version=art.version,
        instrument=instrument,
        priority=priority,
        completeness=completeness,
        screen=_bool(ev.derived("screen")),
        routes=_routes(ev),
        fragment=_tri(ev.derived("fragment")),
        legacy=_tri(ev.derived("legacy")),
        duration=_tri(ev.derived("duration")),
        pattern=_tri(ev.derived("pattern")),
        diary=_diary(answers) if not art.stages or ev.derived("screen").is_true else "not_offered",
        reasons=tuple(reasons),
        closure=closure,
        missing=tuple(missing),
        confirmed=answers.get("confirm") is True,
        handoff=None,
        blocked=_blocked(answers, adaptive=bool(art.stages)),
        correction=ev.correction,
        normative_review=review,
        criteria=_criteria(ev) if art.stages else (),
    )


def synthetic_session(age: int, artifact: KidsArtifact | None = None) -> dict[str, Any]:
    """The negative session the protocol's tests patch. Branch data is not invented."""
    art = artifact or kids_artifact()
    draft: dict[str, Any] = {"age": age}
    if age >= art.adult_min_months:
        return draft
    probe = SessionEval(art, draft)
    for question in art.questions.values():
        if question.id == "age" or question.kind == "text" or question.id in _OPTIONAL:
            continue
        groups = set(art.question_groups[question.id])
        if "EXPAND" in groups or groups & _BRANCH:
            continue
        if not probe._group_applies(question):
            continue
        draft[question.id] = _default(question.id, question.kind, age, art)
    settled = SessionEval(art, draft)
    for qid in list(draft):
        if qid == "age":
            continue
        if not settled.when(art.questions[qid]).is_true:
            del draft[qid]
    return draft


def case_answers(
    patch: dict[str, Any],
    artifact: KidsArtifact | None = None,
    *,
    closure: bool = False,
) -> dict[str, Any]:
    """Synthetic base, then the closure base when asked, then the patch."""
    art = artifact or kids_artifact()
    if closure:
        base_age = art.closure_test_base.get("age", 72)
        age = patch.get("age", base_age)
    else:
        age = patch.get("age", 72)
    if not isinstance(age, int) or isinstance(age, bool):
        age = 72
    answers = synthetic_session(age, art)
    if closure:
        answers.update(art.closure_test_base)
    answers.update(patch)
    return answers


def center_minutes(age: int, artifact: KidsArtifact) -> int:
    """The middle of the recommended hours for ``age``, in minutes."""
    for start, end, low, high in artifact.hours:
        if start <= age <= end:
            return round((low + high) / 2 * 60)
    return 0


def _adult(artifact: KidsArtifact) -> Snapshot:
    return Snapshot(
        version=artifact.version,
        instrument="adult",
        priority=None,
        completeness="UX",
        screen=None,
        routes=(),
        fragment="NA",
        legacy="NA",
        duration="NA",
        pattern="NA",
        diary="not_offered",
        reasons=(),
        closure=(),
        missing=(),
        confirmed=False,
        handoff="adult",
        blocked=None,
        correction=False,
        normative_review=False,
    )


def _priority(ev: SessionEval) -> tuple[str | None, list[Reason]]:
    for code in ev.artifact.priority_order:
        if code == "U4":
            continue
        value = _priority_value(ev, ev.artifact.priority_rules[code])
        if value.is_true:
            return code, _reasons(ev, code)
    return None, []


def _priority_unknown(ev: SessionEval) -> bool:
    return any(
        _priority_value(ev, expr).kind in {"unknown", "not_asked"}
        for expr in ev.artifact.priority_rules.values()
    )


def _priority_value(ev: SessionEval, expr: Any) -> Val:
    if ev.artifact.stages and isinstance(expr, list) and expr[0] in {"any", "all"}:
        values = [_priority_value(ev, child) for child in expr[1:]]
        if expr[0] == "all" and any(value.kind == "na" for value in values):
            # A compound escalation requires evidence for every criterion.
            # An inapplicable recurrence cannot corroborate severe impact.
            return Val.na()
        from morpheo.kids.eval import _all, _any

        return (_all if expr[0] == "all" else _any)(values)
    return ev._eval(expr)


def _reasons(ev: SessionEval, code: str) -> list[Reason]:
    found: list[str] = []
    _leaves(ev, ev.artifact.priority_rules[code], found)
    return [Reason(code, qid, ev.answers.get(qid)) for qid in found]


def _leaves(ev: SessionEval, node: Any, found: list[str]) -> None:
    if not _priority_value(ev, node).is_true:
        return
    art = ev.artifact
    if isinstance(node, str) and node in art.questions:
        if node not in found:
            found.append(node)
        return
    if isinstance(node, str) and node in art.derived:
        _leaves(ev, art.derived[node], found)
        return
    if isinstance(node, list) and node and node[0] in {"any", "all"}:
        for child in node[1:]:
            _leaves(ev, child, found)
        return
    if isinstance(node, list) and node and node[0] in {"eq", "ge", "gt", "lt"}:
        left = node[1]
        if isinstance(left, str) and left in art.questions and left not in found:
            found.append(left)


def _missing(ev: SessionEval) -> list[str]:
    missing: list[str] = []
    for question in ev.artifact.questions.values():
        if ev.artifact.stages:
            if (
                question.ui
                and question.ui.required_to_advance
                and question.id not in _OPTIONAL
                and ev.applicability(question).is_true
                and ev.ref(question.id).kind in {"unknown", "not_asked"}
            ):
                missing.append(question.id)
            continue
        if question.kind == "text" or question.id in _OPTIONAL:
            continue
        value = ev._question(question.id)
        if value.kind == "unknown":
            missing.append(question.id)
    return missing


def _review(ev: SessionEval) -> bool:
    if ev.artifact.stages:
        # A known history contextualizes the reference without changing priority.
        return False
    return ev._flag("preterm") or ev._flag("development")


def _closure(ev: SessionEval) -> tuple[ClosureRule, ...]:
    matched = [rule for rule in ev.artifact.closure if ev._eval(rule.when).is_true]
    matched.sort(key=lambda rule: (_KIND_ORDER[rule.kind], rule.index))
    return tuple(matched)


def _routes(ev: SessionEval) -> tuple[str, ...]:
    opened: list[str] = []
    for route in ev.artifact.route_order:
        if ev.derived(f"route_{route}").is_true:
            opened.append(route)
    return tuple(opened)


def _diary(answers: dict[str, Any]) -> str:
    if "diary" not in answers:
        return "not_offered"
    value = answers["diary"]
    if value is True:
        return "accepted"
    if value is False:
        return "declined"
    return "pending"


def _blocked(answers: dict[str, Any], *, adaptive: bool = False) -> str | None:
    if adaptive:
        for key in ("danger", "today", "age", "guardian"):
            if key in answers and answers[key] is None:
                return key
    if answers.get("guardian") is False:
        return "guardian"
    if "age" in answers and not isinstance(answers["age"], int):
        return "age"
    return None


def _criteria(ev: SessionEval) -> tuple[tuple[str, bool | str | None], ...]:
    if ev.age() is None or ev._eval(["lt", "age", ev.artifact.normative_before]).is_true:
        return tuple((key, "NA") for key in "ABCDE")
    clauses = (
        "sleep_difficulty",
        "impact",
        "opportunity",
        ["all", ["ge", "frequency", 3], ["ge", "days", 3]],
        "months",
    )
    return tuple((key, _tri(ev._eval(expr))) for key, expr in zip("ABCDE", clauses, strict=True))


def _bool(value: Val) -> bool | None:
    if value.is_true:
        return True
    if value.is_false:
        return False
    return None


def _tri(value: Val) -> bool | str | None:
    if value.kind == "na":
        return "NA"
    return _bool(value)


def _default(qid: str, kind: str, age: int, artifact: KidsArtifact) -> Any:
    if qid in {"guardian", "opportunity", "safe"}:
        return True
    if kind == "bool":
        return False
    if qid == "perception":
        return "none"
    if qid == "placed":
        return "back"
    if qid == "roll":
        return "none"
    if qid == "night":
        return center_minutes(age, artifact)
    if qid in {"nap", "wakes", "waso"}:
        return 0
    if qid == "latency":
        return 10
    if kind == "clock":
        return "21:00" if qid == "lights" else "07:00"
    if kind == "enum":
        return artifact.questions[qid].options[0]
    return 0
