"""The caregiver-facing lines. Every sentence is an approved protocol string.

A model may later rephrase these lines. It cannot add one, and U0/U1 stay verbatim.
"""

from __future__ import annotations

from typing import Any

from morpheo.kids.artifact import KidsArtifact
from morpheo.kids.engine import Snapshot
from morpheo.kids.eval import SessionEval
from morpheo.kids.locales import closure_text, message

_STOP = frozenset({"U0", "U1"})


def family_lines(
    artifact: KidsArtifact,
    snapshot: Snapshot,
    answers: dict[str, Any],
    locale: str,
) -> list[str]:
    """Priority first, then only the closure lines the answers actually matched."""
    lines: list[str] = []
    if snapshot.priority is not None:
        lines.append(message(artifact, snapshot.priority, locale))
    if snapshot.completeness == "UX" and snapshot.priority not in _STOP:
        lines.append(message(artifact, "UX", locale))
    if snapshot.priority != "U0" and SessionEval(artifact, answers).derived("risk").is_true:
        lines.append(message(artifact, "risk", locale))
    if snapshot.priority in _STOP:
        return lines
    if answers.get("wrapped") is True and answers.get("roll") is None:
        lines.append(message(artifact, "pending_l", locale))
    if answers.get("can_prepare") is False:
        lines.append(message(artifact, "barrier", locale))
    for rule in snapshot.closure:
        lines.append(closure_text(rule.id, rule.text, locale))
    if snapshot.priority == "U4" and snapshot.completeness == "complete":
        habits_only = bool(snapshot.closure) and all(
            rule.kind == "habit" for rule in snapshot.closure
        )
        mild = answers.get("difficulty") is True and answers.get("severe") is not True
        if not snapshot.closure and snapshot.screen is False:
            lines.append(message(artifact, "clear", locale))
        elif habits_only or mild:
            lines.append(message(artifact, "review", locale))
    return lines
