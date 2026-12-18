"""Trivalent evaluation of the protocol's prefix expressions.

True wins an ``any``. False wins an ``all``. NA is skipped. Unknown never
becomes false. Comparisons with NA or unknown stay NA or unknown.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from morpheo.kids.artifact import KidsArtifact, Question

Kind = Literal["known", "unknown", "na", "not_asked"]
_BRANCH = frozenset({"I", "R", "H", "D", "P", "N", "E", "C", "M"})
_CORE = frozenset({"F0", "L", "BISQ", "BEARS", "COMMON", "HABITS", "ACTION", "END"})


@dataclass(frozen=True)
class Val:
    kind: Kind
    raw: Any = None

    @staticmethod
    def known(raw: Any) -> Val:
        return Val("known", raw)

    @staticmethod
    def unknown() -> Val:
        return Val("unknown")

    @staticmethod
    def na() -> Val:
        return Val("na")

    @property
    def is_true(self) -> bool:
        return self.kind == "known" and self.raw is True

    @property
    def is_false(self) -> bool:
        return self.kind == "known" and self.raw is False


class SessionEval:
    """One pure pass over a set of answers. Nothing here calls a model or a clock."""

    def __init__(
        self,
        artifact: KidsArtifact,
        answers: dict[str, Any],
        context: dict[str, bool] | None = None,
    ) -> None:
        self.artifact = artifact
        self.answers = answers
        self._memo: dict[str, Val] = {}
        self._stack: set[str] = set()
        self._pattern_scope = False
        self.correction = False
        self.context = context or {}

    def applicability(self, question: Question) -> Val:
        if self.artifact.stages:
            gates = (
                self._eval(stage.when)
                for stage in self.artifact.stages
                if stage.id in self.artifact.question_groups[question.id]
            )
            group = _any(gates)
            if not group.is_true:
                return group if group.kind in {"unknown", "not_asked"} else Val.na()
        elif not self._group_applies(question):
            return Val.na()
        return self.when(question)

    def age(self) -> int | None:
        raw = self.answers.get("age")
        if isinstance(raw, int) and not isinstance(raw, bool):
            return raw
        return None

    def instrument(self) -> str | None:
        age = self.age()
        if age is None:
            return None
        if age >= self.artifact.adult_min_months:
            return "adult"
        if age < self.artifact.bisq_before:
            return "BISQ"
        return "BEARS"

    def derived(self, name: str) -> Val:
        if name in self._memo:
            return self._memo[name]
        if name in self._stack:
            return Val.unknown()
        self._stack.add(name)
        value = self._derived(name)
        self._stack.discard(name)
        self._memo[name] = value
        return value

    def when(self, question: Question) -> Val:
        clause = question.when
        if clause is None:
            return Val.known(True)
        if clause == "unsafe":
            return self.derived("unsafe")
        return self._eval(clause)

    def ref(self, name: str) -> Val:
        if name in self.artifact.derived:
            return self.derived(name)
        if name in self.artifact.context_flags:
            return Val.known(self.context.get(name, False))
        if name not in self.artifact.questions:
            return Val.unknown()
        return self._question(name)

    def _derived(self, name: str) -> Val:
        instrument = self.instrument()
        if self.artifact.stages:
            if name == "pattern":
                age = self.age()
                if age is None:
                    return self.ref("age")
                if age < self.artifact.normative_before:
                    return Val.na()
                if instrument == "BEARS" and self.derived("sleep_difficulty").is_false:
                    return Val.known(False)
                if instrument == "BISQ" and self.derived("route_I").is_false:
                    return Val.na()
            return self._eval(self.artifact.derived[name])
        if name == "BISQ_flag" and instrument != "BISQ":
            return Val.na()
        if name == "fragment" and instrument != "BISQ":
            return Val.na()
        if name == "BEARS_flag" and instrument != "BEARS":
            return Val.na()
        if name in {"duration", "fragment"}:
            blocked = self._normative_block()
            if blocked is not None:
                return blocked
        if name == "pattern":
            return self._pattern()
        return self._eval(self.artifact.derived[name])

    def _pattern(self) -> Val:
        age = self.age()
        if age is not None and age < self.artifact.normative_before:
            return Val.na()
        if self._flag("preterm") or self._flag("development"):
            return Val.na()
        if not self.derived("route_I").is_true:
            return Val.na()
        if self._unknown_flag("preterm") or self._unknown_flag("development"):
            return Val.unknown()
        self._pattern_scope = True
        try:
            return self._eval(self.artifact.derived["pattern"])
        finally:
            self._pattern_scope = False

    def _normative_block(self) -> Val | None:
        """Duration and fragmentation stay off until a reference applies."""
        age = self.age()
        if age is not None and age < self.artifact.normative_before:
            return Val.na()
        if self._flag("preterm") or self._flag("development"):
            return Val.na()
        if self._unknown_flag("preterm") or self._unknown_flag("development"):
            return Val.unknown()
        return None

    def _flag(self, name: str) -> bool:
        return self._question(name).is_true

    def _unknown_flag(self, name: str) -> bool:
        return self._question(name).kind == "unknown"

    def _question(self, name: str) -> Val:
        question = self.artifact.questions[name]
        # Stage predicates can refer to their own branch answers (H -> better).
        # Each branch input has a separate prerequisite or is usable only once
        # explicitly collected. The age stages must also scope their inputs.
        if self.artifact.stages:
            clause = self._adaptive_question_scope(question)
        else:
            if not self._group_applies(question):
                return Val.na()
            clause = self.when(question)
        if clause.kind == "na" or clause.is_false:
            return Val.na()
        if name not in self.answers:
            if self.artifact.stages:
                return Val("not_asked") if clause.is_true else clause
            return self._missing(name)
        if not clause.is_true:
            return clause
        raw = self.answers[name]
        if raw is None:
            return Val.unknown()
        return Val.known(raw)

    def _adaptive_question_scope(self, question: Question) -> Val:
        groups = self.artifact.question_groups[question.id]
        if "ENTRY" in groups:
            return self.when(question)
        age = self.age()
        if age is None:
            return self.ref("age")
        if age >= self.artifact.adult_min_months:
            return Val.na()
        if all(group in {"L", "BISQ", "BEARS"} for group in groups):
            return self.applicability(question)
        return self.when(question)

    def _group_applies(self, question: Question) -> bool:
        age = self.age()
        groups = self.artifact.question_groups[question.id]
        art = self.artifact
        if age is None:
            return "F0" in groups
        if age >= art.adult_min_months:
            return "F0" in groups and question.id in {"danger", "today", "age"}
        for group in groups:
            if group == "F0":
                return True
            if group == "L" and age < art.infant_before:
                return True
            if group == "BISQ" and age < art.bisq_before:
                return True
            if group == "BEARS" and art.bisq_before <= age < art.adult_min_months:
                return True
            if group in _CORE and group not in {"F0", "L", "BISQ", "BEARS"}:
                return True
            if group == "EXPAND" or group in _BRANCH:
                return True
        return False

    def _missing(self, name: str) -> Val:
        """An unasked branch or diary item is NA. An applicable core item is unknown."""
        groups = set(self.artifact.question_groups[name])
        if "EXPAND" in groups or groups & _BRANCH:
            if self._pattern_scope:
                return Val.unknown()
            if "EXPAND" in groups:
                opened = self.derived("screen").is_true
            else:
                opened = any(self.derived(f"route_{group}").is_true for group in groups & _BRANCH)
            return Val.unknown() if opened else Val.na()
        clause = self.when(self.artifact.questions[name])
        if clause.kind == "unknown":
            return Val.unknown()
        return Val.unknown()

    def _eval(self, node: Any) -> Val:
        if isinstance(node, str):
            return self.ref(node)
        if isinstance(node, bool):
            return Val.known(node)
        if not isinstance(node, list) or not node:
            return Val.unknown()
        op = node[0]
        if op == "any":
            return _any(self._eval(child) for child in node[1:])
        if op == "all":
            return _all(self._eval(child) for child in node[1:])
        if op in {"eq", "ge", "gt", "lt"}:
            return _compare(op, self._eval(node[1]), node[2])
        if op == "sum":
            return self._sum(node[1:])
        if op == "scope":
            return self._scope(node[1], node[2], node[3])
        if op in {"outside_age", "below_age"}:
            return self._outside_age(below_only=op == "below_age")
        if op == "above_p90":
            return self._above_p90(str(node[2]))
        return Val.unknown()

    def _sum(self, names: list[Any]) -> Val:
        total = 0
        seen = False
        for name in names:
            value = self.ref(str(name))
            if value.kind == "na" and not self.artifact.stages:
                continue
            if value.kind != "known" and self.artifact.stages:
                return value
            if value.kind != "known" or isinstance(value.raw, bool):
                return Val.unknown()
            if not isinstance(value.raw, (int, float)):
                return Val.unknown()
            total += int(value.raw)
            seen = True
        if not seen:
            return Val.na()
        if total > 1440:
            self.correction = True
            if self.artifact.stages:
                return Val.unknown()
        return Val.known(total)

    def _scope(self, start: int, end: int, expr: Any) -> Val:
        age = self.age()
        if age is None:
            return self.ref("age") if self.artifact.stages else Val.unknown()
        if age < start or age > end:
            return Val.na()
        return self._eval(expr)

    def _outside_age(self, *, below_only: bool = False) -> Val:
        age = self.age()
        if self.artifact.stages:
            blocked = self._adaptive_reference_gate()
            if blocked is not None:
                return blocked
        total = self.derived("total")
        if self.artifact.stages and total.kind != "known":
            return total
        if age is None or total.kind != "known" or isinstance(total.raw, bool):
            return Val.unknown() if total.kind != "na" else Val.na()
        for start, end, low, high in self.artifact.hours:
            if start <= age <= end:
                minutes = int(total.raw)
                return Val.known(minutes < low * 60 or (not below_only and minutes > high * 60))
        return Val.na()

    def _above_p90(self, column: str) -> Val:
        age = self.age()
        if age is None:
            return Val.unknown()
        row = self.artifact.p90_rows.get(age)
        if row is None or column not in row:
            return Val.na()
        if self.artifact.stages:
            blocked = self._adaptive_reference_gate()
            if blocked is not None:
                return blocked
        value = self.ref(column)
        if self.artifact.stages and value.kind != "known":
            return value
        if value.kind != "known" or isinstance(value.raw, bool):
            return Val.na() if value.kind == "na" else Val.unknown()
        if not isinstance(value.raw, (int, float)):
            return Val.unknown()
        return Val.known(float(value.raw) > row[column])

    def _adaptive_reference_gate(self) -> Val | None:
        age = self.age()
        if age is None:
            return self.ref("age")
        if age < self.artifact.normative_before:
            return Val.na()
        if age < self.artifact.bisq_before:
            preterm = self.ref("preterm")
            if preterm.is_true:
                return Val.na()
            if preterm.kind != "known":
                return preterm
        return None


def _any(values: Any) -> Val:
    saw_value = False
    unknown = False
    pending = False
    for value in values:
        if value.kind == "na":
            continue
        saw_value = True
        if value.is_true:
            return Val.known(True)
        if value.kind == "unknown":
            unknown = True
        if value.kind == "not_asked":
            pending = True
    if not saw_value:
        return Val.na()
    if unknown:
        return Val.unknown()
    if pending:
        return Val("not_asked")
    return Val.known(False)


def _all(values: Any) -> Val:
    saw_value = False
    unknown = False
    pending = False
    for value in values:
        if value.kind == "na":
            continue
        saw_value = True
        if value.is_false:
            return Val.known(False)
        if value.kind == "unknown":
            unknown = True
        if value.kind == "not_asked":
            pending = True
    if not saw_value:
        return Val.na()
    if unknown:
        return Val.unknown()
    if pending:
        return Val("not_asked")
    return Val.known(True)


def _compare(op: str, left: Val, right: Any) -> Val:
    if left.kind != "known":
        return Val(left.kind)
    if op == "eq":
        return Val.known(type(left.raw) is type(right) and left.raw == right)
    if isinstance(left.raw, bool) or not isinstance(left.raw, (int, float)):
        return Val.unknown()
    if not isinstance(right, (int, float)) or isinstance(right, bool):
        return Val.unknown()
    if op == "ge":
        return Val.known(left.raw >= right)
    if op == "gt":
        return Val.known(left.raw > right)
    if op == "lt":
        return Val.known(left.raw < right)
    return Val.unknown()
