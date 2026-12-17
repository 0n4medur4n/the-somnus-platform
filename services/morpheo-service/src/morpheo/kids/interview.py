"""Which Kids question comes next. The order is the protocol's flow, nothing else."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from morpheo.kids.artifact import KidsArtifact, kids_artifact
from morpheo.kids.engine import Snapshot, evaluate
from morpheo.kids.eval import SessionEval

SUMMARY = "summary"
REVISE = "revise"


@dataclass(frozen=True)
class KidsStep:
    key: str
    question_id: str
    kind: str  # "ask" | "info" | "revise"


def next_question(answers: dict[str, Any], artifact: KidsArtifact | None = None) -> KidsStep | None:
    """The next thing to show, or None when the interview must stop or is finished."""
    art = artifact or kids_artifact()
    ev = SessionEval(art, answers)
    snapshot = evaluate(answers, art)
    if snapshot.priority in {"U0", "U1"} or snapshot.handoff == "adult":
        return None
    if snapshot.blocked is not None:
        return None
    if answers.get("confirm") is False:
        return KidsStep(REVISE, REVISE, "revise")
    if answers.get("confirm") is True:
        return None
    for qid in _schedule(ev, snapshot):
        if qid in answers:
            continue
        question = art.questions[qid]
        if not ev.when(question).is_true:
            continue
        if qid == "confirm" and SUMMARY not in answers:
            return KidsStep(SUMMARY, SUMMARY, "info")
        return KidsStep(qid, qid, "ask")
    return None


def _schedule(ev: SessionEval, snapshot: Snapshot) -> list[str]:
    art = ev.artifact
    age = ev.age()
    if age is None:
        return list(art.groups["F0"])
    if age >= art.adult_min_months:
        return []
    ordered: list[str] = []
    ordered.extend(art.groups["F0"])
    if age < art.infant_before:
        ordered.extend(art.groups["L"])
    if age < art.bisq_before:
        ordered.extend(art.groups["BISQ"])
    else:
        ordered.extend(art.groups["BEARS"])
    ordered.extend(art.groups["COMMON"])
    ordered.extend(qid for qid in art.groups["HABITS"] if ev.when(art.questions[qid]).is_true)
    if snapshot.screen is True:
        ordered.extend(art.groups["EXPAND"])
        for route in art.route_order:
            if route in snapshot.routes:
                ordered.extend(art.groups[route])
    ordered.extend(qid for qid in art.groups["ACTION"] if ev.when(art.questions[qid]).is_true)
    ordered.extend(art.groups["END"])
    return _unique(ordered)


def _unique(ids: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for qid in ids:
        if qid in seen:
            continue
        seen.add(qid)
        ordered.append(qid)
    return ordered
