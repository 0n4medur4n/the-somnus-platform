"""Load and validate the Kids protocol artifact.

The JSON is the executable specification. This module rejects duplicates, dangling
references, unknown operators, cycles, and overlapping reference bands. It does
not decide a clinical result.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

CLINICAL_DIR = Path(__file__).resolve().parents[3] / "clinical"
ARTIFACT_FILE = CLINICAL_DIR / "Morpheo_Kids_v04.json"
V06_FILE = CLINICAL_DIR / "Morpheo_Kids_v06.json"
V06_VERSION = "0.6.2"
V06_DRAFT_VERSION = "0.6.0-draft"
V06_ARTIFACT_FILES = {
    V06_VERSION: V06_FILE,
    "0.6.1": CLINICAL_DIR / "Morpheo_Kids_v0.6.1.json",
    "0.6.0": CLINICAL_DIR / "Morpheo_Kids_v0.6.0.json",
    V06_DRAFT_VERSION: CLINICAL_DIR / "Morpheo_Kids_v06_draft.json",
}
PROMPTS_DIR = CLINICAL_DIR / "kids" / "prompts"

AnswerKind = Literal[
    "bool", "int", "number", "min", "clock", "text", "enum", "multi_select", "object"
]
Status = Literal["known", "unknown", "not_observed", "declined"]
Component = Literal[
    "single_select",
    "multi_select",
    "textarea",
    "duration",
    "time",
    "age_years_months",
    "integer",
    "number",
    "field_group",
]
_OPS = frozenset(
    {
        "any",
        "all",
        "eq",
        "ge",
        "gt",
        "lt",
        "sum",
        "scope",
        "outside_age",
        "below_age",
        "above_p90",
    }
)
_ROUTE_GROUPS = frozenset({"I", "R", "H", "D", "P", "N", "E", "C", "M"})
_FLOW_L = re.compile(r"^L if age < (\d+)$")
_FLOW_INSTRUMENT = re.compile(r"^BISQ if age < (\d+) else BEARS$")
_VARIANT = re.compile(r"^(\d+)-(\d+)$")
_KNOWN_FLOW = frozenset(
    {
        "F0",
        "COMMON",
        "HABITS regardless of screen",
        "EXPAND if screen true",
        "active routes in order",
        "ACTION if applicable",
        "END",
        "resolve",
    }
)


class KidsArtifactError(ValueError):
    """The protocol file is not safe to execute."""


class UiOption(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    value: str | bool
    label: str = Field(min_length=1)
    exclusive: bool = False


class UiField(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    id: str
    label: str = Field(min_length=1)
    component: Literal["time", "textarea", "quantity_unit"]
    required: bool
    allowed_statuses: list[Status]
    format: Literal["HH:mm"] | None = None
    max_length: int | None = Field(default=None, gt=0, le=2000)
    min: int | None = Field(default=None, ge=0)
    integer: Literal[True] | None = None
    units: list[Literal["seconds", "minutes", "hours"]] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_component(self) -> UiField:
        _status_list(self.allowed_statuses)
        if self.component == "time" and self.format != "HH:mm":
            raise KidsArtifactError("time fields require HH:mm")
        if self.component == "textarea" and self.max_length is None:
            raise KidsArtifactError("text fields require a length limit")
        if self.component == "quantity_unit" and (
            self.integer is not True
            or self.min is None
            or not self.units
            or len(self.units) != len(set(self.units))
        ):
            raise KidsArtifactError("quantity fields require distinct units and a minimum")
        return self


class UiDetail(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    optional: Literal[True]
    max_length: int = Field(gt=0, le=300)
    store_separately: Literal[True]


class QuestionUi(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    component: Component
    allowed_statuses: list[Status]
    allow_free_text: bool
    required_to_advance: bool
    options: list[UiOption] = Field(default_factory=list)
    options_from: Literal["matched_optional_closure_ids"] | None = None
    max_selected: int | None = Field(default=None, gt=0)
    fields: list[UiField] = Field(default_factory=list)
    min: int | None = Field(default=None, ge=0)
    max: int | None = Field(default=None, ge=0)
    step: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    unit: str | None = None
    years_min: Literal[0] | None = None
    years_max: Literal[150] | None = None
    months_min: Literal[0] | None = None
    months_max: Literal[11] | None = None
    normalize: Literal["12*years+months"] | None = None
    format: Literal["HH:mm"] | None = None
    max_length: int | None = Field(default=None, gt=0, le=2000)
    skip_label: str | None = None
    skip_semantics: str | None = None
    other_detail: UiDetail | None = None
    prefill_from_verified_profile: bool = False

    @model_validator(mode="after")
    def validate_component(self) -> QuestionUi:
        _status_list(self.allowed_statuses)
        _unique_ids(self.options, "options", lambda option: option.value)
        _unique_ids(self.fields, "fields", lambda field: field.id)
        if self.min is not None and self.max is not None and self.min > self.max:
            raise KidsArtifactError("question has an inverted range")
        if self.component in {"single_select", "multi_select"} and not (
            bool(self.options) ^ bool(self.options_from)
        ):
            raise KidsArtifactError("select must have one source of options")
        if self.allow_free_text != (self.component == "textarea"):
            raise KidsArtifactError("free text requires a textarea")
        if self.component == "textarea" and self.max_length is None:
            raise KidsArtifactError("textarea requires a length limit")
        if self.component == "time" and self.format != "HH:mm":
            raise KidsArtifactError("time requires HH:mm")
        if (self.component == "field_group") != bool(self.fields):
            raise KidsArtifactError("field_group requires explicit fields")
        if self.other_detail and not any(option.value == "other" for option in self.options):
            raise KidsArtifactError("detail requires an explicit other option")
        return self


def _status_list(statuses: list[Status]) -> None:
    if "known" not in statuses or len(statuses) != len(set(statuses)):
        raise KidsArtifactError("allowed_statuses must be unique and include known")


def _unique_ids(items: list[Any], label: str, key: Any) -> None:
    if len(items) != len({key(item) for item in items}):
        raise KidsArtifactError(f"duplicate {label}")


@dataclass(frozen=True)
class Question:
    id: str
    kind: AnswerKind
    prompt: str
    variants: dict[str, str]
    when: Any
    minimum: int | None
    maximum: int | None
    options: tuple[str, ...]
    unit: str | None
    ui: QuestionUi | None = None


@dataclass(frozen=True)
class Stage:
    id: str
    when: Any


@dataclass(frozen=True)
class ClosureRule:
    id: str
    when: Any
    text: str
    kind: str
    index: int


@dataclass(frozen=True)
class KidsArtifact:
    """The validated protocol, plus the hash stamped on every session."""

    version: str
    sha256: str
    production_enabled: bool
    questions: dict[str, Question]
    groups: dict[str, tuple[str, ...]]
    question_groups: dict[str, tuple[str, ...]]
    flow: tuple[str, ...]
    route_order: tuple[str, ...]
    derived: dict[str, Any]
    priority_rules: dict[str, Any]
    priority_order: tuple[str, ...]
    messages: dict[str, str]
    gates: dict[str, Any]
    hours: tuple[tuple[int, int, int, int], ...]
    p90_columns: tuple[str, ...]
    p90_rows: dict[int, dict[str, float]]
    closure: tuple[ClosureRule, ...]
    immediate_kinds: frozenset[str]
    follow_up_days: int
    max_optional_goals: int
    tests: tuple[tuple[dict[str, Any], dict[str, Any]], ...]
    closure_tests: tuple[dict[str, Any], ...]
    closure_test_base: dict[str, Any]
    adult_min_months: int
    infant_before: int
    bisq_before: int
    normative_before: int
    stages: tuple[Stage, ...] = ()
    context_flags: frozenset[str] = frozenset()
    diary_target: int = 15
    diary_minimum: int = 7

    def question(self, question_id: str) -> Question:
        try:
            return self.questions[question_id]
        except KeyError as exc:
            raise KidsArtifactError(f"unknown question {question_id}") from exc


def parse(raw: dict[str, Any], *, sha256: str) -> KidsArtifact:
    """Validate ``raw`` and return the artifact. ``sha256`` is the file hash."""
    version = raw.get("version")
    if not isinstance(version, str) or not version:
        raise KidsArtifactError("version is required")
    if not isinstance(raw.get("production_enabled"), bool):
        raise KidsArtifactError("production_enabled must be a boolean")

    adaptive = "stages" in raw
    questions = _questions(raw.get("questions"), adaptive=adaptive)
    groups = _groups(raw.get("groups"), questions)
    question_groups = _invert(groups)
    missing = [qid for qid in questions if qid not in question_groups]
    if missing:
        raise KidsArtifactError(f"questions not in any group: {missing}")

    derived = raw.get("derived")
    if not isinstance(derived, dict):
        raise KidsArtifactError("derived must be an object")
    priority = raw.get("priority_first_true")
    if not isinstance(priority, dict):
        raise KidsArtifactError("priority_first_true must be an object")
    context = (
        frozenset(_object(raw.get("context_flags"), "context_flags")) if adaptive else frozenset()
    )
    names = set(questions) | set(derived) | context
    if len(names) != len(questions) + len(derived) + len(context):
        raise KidsArtifactError("question, derived and context ids must be disjoint")
    for name, expr in {**derived, **priority}.items():
        _walk(expr, names, where=name)
    stages = _stages(raw["stages"], groups, names) if adaptive else ()
    predicates = {qid: question.when for qid, question in questions.items()} if adaptive else {}
    for qid, expr in predicates.items():
        _walk(expr, names, where=qid)
    _cycles({**derived, **predicates})

    hours, p90_columns, p90_rows = _references(raw.get("references"))
    _check_p90_columns({**derived, **priority, **predicates}, p90_columns)
    closure, immediate, follow_up, max_goals = _closure(raw.get("closure"), names)
    flow = () if adaptive else _flow(raw.get("flow"))
    infant_before, bisq_before = _stage_thresholds(stages) if adaptive else _thresholds(flow)
    gates = raw.get("gates")
    if not isinstance(gates, dict):
        raise KidsArtifactError("gates must be an object")
    adult = gates.get("adult_min_months")
    if not isinstance(adult, int):
        raise KidsArtifactError("gates.adult_min_months is required")
    messages = raw.get("messages")
    if not isinstance(messages, dict) or not all(isinstance(v, str) for v in messages.values()):
        raise KidsArtifactError("messages must be strings")
    route_order = raw.get("route_order")
    if not isinstance(route_order, list) or not all(isinstance(r, str) for r in route_order):
        raise KidsArtifactError("route_order must be a list of strings")
    for route in route_order:
        if route not in _ROUTE_GROUPS or route not in groups:
            raise KidsArtifactError(f"unknown route {route}")
    priority_order = tuple(raw["priority_order"]) if adaptive else tuple(priority)
    if adaptive and (
        priority_order != ("U0", "U1", "U2", "U3", "U4")
        or set(priority) != set(priority_order[:-1])
        or tuple(stage.id for stage in stages if stage.id in _ROUTE_GROUPS) != tuple(route_order)
    ):
        raise KidsArtifactError("invalid priority or route ordering")
    diary = _object(raw.get("diary"), "diary")
    target = diary.get("target_days", 15)
    minimum = diary.get("min_provisional", 7)
    if type(target) is not int or type(minimum) is not int or not 1 <= minimum <= target:
        raise KidsArtifactError("invalid diary coverage bands")

    return KidsArtifact(
        version=version,
        sha256=sha256,
        production_enabled=bool(raw["production_enabled"]),
        questions=questions,
        groups=groups,
        question_groups=question_groups,
        flow=flow,
        route_order=tuple(route_order),
        derived=derived,
        priority_rules=priority,
        priority_order=priority_order,
        messages={str(k): str(v) for k, v in messages.items()},
        gates=gates,
        hours=hours,
        p90_columns=p90_columns,
        p90_rows=p90_rows,
        closure=closure,
        immediate_kinds=immediate,
        follow_up_days=follow_up,
        max_optional_goals=max_goals,
        tests=_pairs(raw.get("tests")),
        closure_tests=_closure_tests(raw.get("closure_tests")),
        closure_test_base=_object(raw.get("closure_test_base"), "closure_test_base"),
        adult_min_months=adult,
        infant_before=infant_before,
        bisq_before=bisq_before,
        normative_before=4,
        stages=stages,
        context_flags=context,
        diary_target=target,
        diary_minimum=minimum,
    )


def load(path: Path = ARTIFACT_FILE) -> KidsArtifact:
    """Read the protocol file and validate it."""
    try:
        text = path.read_text(encoding="utf-8")
        raw = json.loads(text, object_pairs_hook=_unique_object)
    except (OSError, json.JSONDecodeError) as exc:
        raise KidsArtifactError(f"{path.name} is not valid JSON: {exc}") from exc
    if not isinstance(raw, dict):
        raise KidsArtifactError(f"{path.name} must be an object")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return parse(raw, sha256=digest)


@lru_cache(maxsize=1)
def kids_artifact() -> KidsArtifact:
    """The historical protocol, retained for pinned sessions."""
    return load()


@lru_cache(maxsize=4)
def kids_v06_artifact(version: str = V06_VERSION) -> KidsArtifact:
    from morpheo.kids.v06_ui import validate_v06_locales

    path = V06_ARTIFACT_FILES[version]
    artifact = load(path)
    production_enabled = version != V06_DRAFT_VERSION
    if artifact.version != version or artifact.production_enabled != production_enabled:
        raise KidsArtifactError(f"{path.name} has an unexpected version or approval state")
    validate_v06_locales(artifact.questions)
    return artifact


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise KidsArtifactError(f"duplicate artifact key {key}")
        result[key] = value
    return result


def _questions(raw: Any, *, adaptive: bool = False) -> dict[str, Question]:
    if not isinstance(raw, dict) or not raw:
        raise KidsArtifactError("questions must be a non-empty object")
    parsed: dict[str, Question] = {}
    for qid, body in raw.items():
        if not isinstance(qid, str) or not isinstance(body, dict):
            raise KidsArtifactError(f"bad question {qid}")
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            raise KidsArtifactError(f"{qid} needs a prompt")
        variants = body.get("variants") or {}
        if not isinstance(variants, dict):
            raise KidsArtifactError(f"{qid} variants must be an object")
        for key, text in variants.items():
            if not isinstance(key, str) or _VARIANT.fullmatch(key) is None:
                raise KidsArtifactError(f"{qid} variant {key} must be start-end")
            if not isinstance(text, str) or not text.strip():
                raise KidsArtifactError(f"{qid} variant {key} needs text")
        ranges = sorted(tuple(map(int, key.split("-"))) for key in variants)
        if any(
            start > end or (i and start <= ranges[i - 1][1])
            for i, (start, end) in enumerate(ranges)
        ):
            raise KidsArtifactError(f"{qid} variants overlap or are inverted")
        ui = QuestionUi.model_validate(body.get("ui")) if adaptive else None
        clinical_type = str(body.get("type"))
        kind, minimum, maximum, options, unit = _type_of(clinical_type, qid)
        if ui:
            _validate_ui_type(qid, kind, options, ui)
            minimum, maximum, unit = ui.min, ui.max, ui.unit
            if kind == "enum":
                options = tuple(str(option.value) for option in ui.options)
        parsed[qid] = Question(
            id=qid,
            kind=kind,
            prompt=prompt,
            variants={str(k): str(v) for k, v in variants.items()},
            when=body.get("when"),
            minimum=minimum,
            maximum=maximum,
            options=options,
            unit=unit,
            ui=ui,
        )
    return parsed


def _type_of(
    raw: str, qid: str
) -> tuple[AnswerKind, int | None, int | None, tuple[str, ...], str | None]:
    if raw == "bool":
        return "bool", None, None, (), None
    if raw == "text":
        return "text", None, None, (), None
    if raw == "clock":
        return "clock", None, None, (), None
    if raw == "min":
        return "min", 0, 1440, (), "min"
    if raw == "number":
        return "number", 0, None, (), None
    if raw == "multi_select":
        return "multi_select", None, None, (), None
    if raw == "object":
        return "object", None, None, (), None
    if raw == "single_select":
        return "enum", None, None, (), None
    if raw.startswith("int:"):
        parts = raw.split(":")
        if len(parts) != 3:
            raise KidsArtifactError(f"{qid} has a bad int type")
        return "int", int(parts[1]), int(parts[2]), (), None
    if "|" in raw:
        options = tuple(raw.split("|"))
        if len(options) < 2 or any(not item for item in options):
            raise KidsArtifactError(f"{qid} has an empty option")
        return "enum", None, None, options, None
    raise KidsArtifactError(f"{qid} has an unknown type {raw}")


def _groups(raw: Any, questions: dict[str, Question]) -> dict[str, tuple[str, ...]]:
    if not isinstance(raw, dict) or not raw:
        raise KidsArtifactError("groups must be a non-empty object")
    groups: dict[str, tuple[str, ...]] = {}
    for name, ids in raw.items():
        if not isinstance(name, str) or not isinstance(ids, list):
            raise KidsArtifactError(f"bad group {name}")
        if len(ids) != len(set(ids)):
            raise KidsArtifactError(f"duplicate id in group {name}")
        for qid in ids:
            if qid not in questions:
                raise KidsArtifactError(f"group {name} references unknown {qid}")
        groups[name] = tuple(ids)
    return groups


def _validate_ui_type(qid: str, kind: AnswerKind, options: tuple[str, ...], ui: QuestionUi) -> None:
    expected: dict[Component, AnswerKind] = {
        "age_years_months": "int",
        "integer": "int",
        "number": "number",
        "duration": "min",
        "time": "clock",
        "textarea": "text",
        "multi_select": "multi_select",
        "field_group": "object",
        "single_select": "bool" if kind == "bool" else "enum",
    }
    if expected[ui.component] != kind:
        raise KidsArtifactError(f"{qid} component and answer type differ")
    values = {option.value for option in ui.options}
    if kind == "bool" and values != {False, True}:
        raise KidsArtifactError(f"{qid} must define its boolean options")
    if kind in {"enum", "multi_select"} and any(not isinstance(value, str) for value in values):
        raise KidsArtifactError(f"{qid} needs string options")
    if options and values != set(options):
        raise KidsArtifactError(f"{qid} option values and answer type differ")
    if ui.options_from and (qid != "goal" or ui.max_selected is None):
        raise KidsArtifactError("dynamic goal options require a selection limit")


def _stages(raw: Any, groups: dict[str, tuple[str, ...]], names: set[str]) -> tuple[Stage, ...]:
    if not isinstance(raw, list):
        raise KidsArtifactError("stages must be an array")
    stages: list[Stage] = []
    for item in raw:
        if not isinstance(item, dict) or set(item) != {"id", "when"} or item["id"] not in groups:
            raise KidsArtifactError("invalid stage")
        _walk(item["when"], names, where=item["id"])
        stages.append(Stage(item["id"], item["when"]))
    if len(stages) != len(groups) or {stage.id for stage in stages} != set(groups):
        raise KidsArtifactError("each group must have one stage")
    if stages[0].id != "ENTRY" or stages[-1].id != "END":
        raise KidsArtifactError("stages must start at ENTRY and finish at END")
    return tuple(stages)


def _stage_thresholds(stages: tuple[Stage, ...]) -> tuple[int, int]:
    gates = {stage.id: stage.when for stage in stages}
    infant, bisq, bears = (gates[k] for k in ("L", "BISQ", "BEARS"))
    if (
        not isinstance(infant, list)
        or infant[:2] != ["lt", "age"]
        or not isinstance(bisq, list)
        or bisq[:2] != ["lt", "age"]
        or type(infant[2]) is not int
        or type(bisq[2]) is not int
        or not 0 < infant[2] < bisq[2]
        or bears != ["ge", "age", bisq[2]]
    ):
        raise KidsArtifactError("invalid age gates")
    return infant[2], bisq[2]


def _invert(groups: dict[str, tuple[str, ...]]) -> dict[str, tuple[str, ...]]:
    found: dict[str, list[str]] = {}
    for name, ids in groups.items():
        for qid in ids:
            found.setdefault(qid, []).append(name)
    return {qid: tuple(names) for qid, names in found.items()}


def _walk(node: Any, names: set[str], *, where: str) -> None:
    if type(node) is bool:
        return
    if isinstance(node, str):
        if node not in names:
            raise KidsArtifactError(f"{where} references unknown {node}")
        return
    if not isinstance(node, list) or not node or not isinstance(node[0], str):
        raise KidsArtifactError(f"{where} has a bad expression")
    op = node[0]
    if op not in _OPS:
        raise KidsArtifactError(f"{where} uses unknown operator {op}")
    if op in {"eq", "ge", "gt", "lt"}:
        if len(node) != 3:
            raise KidsArtifactError(f"{where} {op} needs 2 operands")
        _walk(node[1], names, where=where)
        if type(node[2]) not in {str, int, float, bool}:
            raise KidsArtifactError(f"{where} {op} literal must be a scalar")
        if op != "eq" and type(node[2]) not in {int, float}:
            raise KidsArtifactError(f"{where} {op} literal must be numeric")
        return
    if op == "scope":
        if (
            len(node) != 4
            or type(node[1]) is not int
            or type(node[2]) is not int
            or node[1] > node[2]
        ):
            raise KidsArtifactError(f"{where} scope needs start, end, expression")
        _walk(node[3], names, where=where)
        return
    if op in {"outside_age", "below_age"}:
        if node[1:] != ["age", "total"]:
            raise KidsArtifactError(f"{where} outside_age must compare age and total")
        return
    if op == "above_p90":
        if len(node) != 3 or node[1] != "age" or not isinstance(node[2], str):
            raise KidsArtifactError(f"{where} above_p90 needs age and a column")
        return
    if len(node) < 2:
        raise KidsArtifactError(f"{where} {op} needs operands")
    for child in node[1:]:
        _walk(child, names, where=where)


def _check_p90_columns(exprs: dict[str, Any], columns: tuple[str, ...]) -> None:
    allowed = set(columns[1:])

    def walk(node: Any) -> None:
        if not isinstance(node, list) or not node:
            return
        if node[0] == "above_p90" and node[2] not in allowed:
            raise KidsArtifactError(f"above_p90 column {node[2]} is not in the table")
        for child in node[1:]:
            walk(child)

    for expr in exprs.values():
        walk(expr)


def _cycles(derived: dict[str, Any]) -> None:
    edges: dict[str, set[str]] = {name: set() for name in derived}
    for name, expr in derived.items():
        _deps(expr, derived, edges[name])
    visiting: set[str] = set()
    visited: set[str] = set()

    def visit(name: str) -> None:
        if name in visited:
            return
        if name in visiting:
            raise KidsArtifactError(f"cycle in derived at {name}")
        visiting.add(name)
        for dep in edges[name]:
            visit(dep)
        visiting.remove(name)
        visited.add(name)

    for name in derived:
        visit(name)


def _deps(node: Any, derived: dict[str, Any], into: set[str]) -> None:
    if isinstance(node, str):
        if node in derived:
            into.add(node)
        return
    if isinstance(node, list):
        children = node[1:2] if node[0] in {"eq", "ge", "gt", "lt"} else node[1:]
        for child in children:
            _deps(child, derived, into)


def _references(
    raw: Any,
) -> tuple[tuple[tuple[int, int, int, int], ...], tuple[str, ...], dict[int, dict[str, float]]]:
    if not isinstance(raw, dict):
        raise KidsArtifactError("references must be an object")
    bands_raw = raw.get("hours_inclusive")
    if not isinstance(bands_raw, list) or not bands_raw:
        raise KidsArtifactError("hours_inclusive is required")
    bands: list[tuple[int, int, int, int]] = []
    previous_end = -1
    for row in bands_raw:
        if not isinstance(row, list) or len(row) != 4 or not all(isinstance(n, int) for n in row):
            raise KidsArtifactError("hours_inclusive rows must be start, end, low, high")
        start, end, low, high = (int(n) for n in row)
        if start > end or low > high or start <= previous_end:
            raise KidsArtifactError("hours_inclusive bands overlap or are inverted")
        previous_end = end
        bands.append((start, end, low, high))
    columns = raw.get("p90_columns")
    rows = raw.get("p90")
    if not isinstance(columns, list) or not isinstance(rows, list):
        raise KidsArtifactError("p90 table is required")
    col_names = tuple(str(c) for c in columns)
    if not col_names or col_names[0] != "month":
        raise KidsArtifactError("p90_columns must start with month")
    parsed: dict[int, dict[str, float]] = {}
    for row in rows:
        if not isinstance(row, list) or len(row) != len(col_names):
            raise KidsArtifactError("p90 row width does not match columns")
        month = row[0]
        if not isinstance(month, int) or month in parsed:
            raise KidsArtifactError("p90 months must be unique integers")
        parsed[month] = {col_names[i]: float(row[i]) for i in range(1, len(col_names))}
    proxy = raw.get("duration_proxy")
    if isinstance(proxy, dict) and proxy.get("enabled") is True:
        raise KidsArtifactError("duration_proxy must stay disabled")
    return tuple(bands), col_names, parsed


def _closure(raw: Any, names: set[str]) -> tuple[tuple[ClosureRule, ...], frozenset[str], int, int]:
    if not isinstance(raw, dict):
        raise KidsArtifactError("closure must be an object")
    rules_raw = raw.get("rules")
    if not isinstance(rules_raw, list):
        raise KidsArtifactError("closure.rules must be a list")
    rules: list[ClosureRule] = []
    seen: set[str] = set()
    for index, rule in enumerate(rules_raw):
        if not isinstance(rule, dict):
            raise KidsArtifactError("closure rule must be an object")
        rid = rule.get("id")
        kind = rule.get("kind")
        text = rule.get("text")
        if not isinstance(rid, str) or rid in seen:
            raise KidsArtifactError("closure rule ids must be unique")
        if kind not in {"safety", "info", "route", "habit"}:
            raise KidsArtifactError(f"closure {rid} has an unknown kind")
        if not isinstance(text, str) or not text.strip():
            raise KidsArtifactError(f"closure {rid} needs text")
        _walk(rule.get("when"), names, where=rid)
        seen.add(rid)
        rules.append(ClosureRule(rid, rule.get("when"), text, str(kind), index))
    immediate = raw.get("immediate_kinds")
    if not isinstance(immediate, list):
        raise KidsArtifactError("closure.immediate_kinds is required")
    follow = raw.get("follow_up_days")
    goals = raw.get("max_optional_goals")
    if not isinstance(follow, int) or not isinstance(goals, int):
        raise KidsArtifactError("closure follow_up_days and max_optional_goals are required")
    if raw.get("allow_free_generation") is not False:
        raise KidsArtifactError("closure.allow_free_generation must stay false")
    return tuple(rules), frozenset(str(k) for k in immediate), follow, goals


def _flow(raw: Any) -> tuple[str, ...]:
    if not isinstance(raw, list) or not raw:
        raise KidsArtifactError("flow must be a list")
    items = tuple(str(item) for item in raw)
    for item in items:
        if item in _KNOWN_FLOW or _FLOW_L.fullmatch(item) or _FLOW_INSTRUMENT.fullmatch(item):
            continue
        raise KidsArtifactError(f"unrecognised flow step {item}")
    return items


def _thresholds(flow: tuple[str, ...]) -> tuple[int, int]:
    infant: int | None = None
    bisq: int | None = None
    for item in flow:
        matched_l = _FLOW_L.fullmatch(item)
        matched_i = _FLOW_INSTRUMENT.fullmatch(item)
        if matched_l:
            infant = int(matched_l.group(1))
        if matched_i:
            bisq = int(matched_i.group(1))
    if infant is None or bisq is None:
        raise KidsArtifactError("flow must name the L and BISQ/BEARS age cuts")
    return infant, bisq


def _pairs(raw: Any) -> tuple[tuple[dict[str, Any], dict[str, Any]], ...]:
    if not isinstance(raw, list):
        raise KidsArtifactError("tests must be a list")
    pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for item in raw:
        if not isinstance(item, list) or len(item) != 2:
            raise KidsArtifactError("each test is [patch, expected]")
        pairs.append((_object(item[0], "patch"), _object(item[1], "expected")))
    return tuple(pairs)


def _closure_tests(raw: Any) -> tuple[dict[str, Any], ...]:
    if not isinstance(raw, list):
        raise KidsArtifactError("closure_tests must be a list")
    return tuple(_object(item, "closure test") for item in raw)


def _object(raw: Any, where: str) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise KidsArtifactError(f"{where} must be an object")
    return raw
