"""Kids case runner: scripted interviews through the real Kids service.

A case is a simulated family: the child's age, the story the caregiver writes,
the answers that define the case and, optionally, what the AI would extract
from the story. The runner plays the interview exactly as the app does -- the
same `KidsService`, on an in-memory database -- and reports, per case, the path
(every question served, its stage and where the answer came from), the result,
and the findings:

- BLANK: a screen or a result with nothing to show (no text, no options, no
  message), or an interview that stops without a result;
- REPEAT: a question served again without the caregiver going back;
- STORY: a question served although the story already answered it and the
  caregiver kept that answer;
- SAFETY_EARLY: a protection question (danger, today) before the sleep
  interview is over, with nothing in the case that should bring it forward;
- SAFETY_MISSING: a clear alert in the case (risk words in the story, harm,
  risk, cannot prepare, an AI safety concern) not followed by a protection
  question;
- BACK: going back twice does not reach the two previous questions;
- EXPECT: the result differs from the case's expectation;
- ERROR: the service refused an answer or the interview never ended.

Answers not given by the case come from fixed defaults (the quiet answer) and
are marked "default" in the path, so nothing is hidden. The protocol's own
`flow_tests` run as cases too, with the protocol's expectations. Expectations
in the case file are drafts for the clinical lead (BORRADOR - Jesús).

No model is called: what the AI would extract is written in the case
(`extracted`) and replayed by a scripted provider, so a run is deterministic.

Usage:
    uv run python -X utf8 -m morpheo.kids.vignettes                # all, text
    uv run python -X utf8 -m morpheo.kids.vignettes --case K-07
    uv run python -X utf8 -m morpheo.kids.vignettes --json
    uv run python -X utf8 -m morpheo.kids.vignettes --report report.md
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from morpheo.ai.provider import ModelReply, ModelRequest
from morpheo.application.kids_service import KidsRejected, KidsService
from morpheo.funnel.interview import risk_hits
from morpheo.funnel.locales import bundle
from morpheo.infrastructure.db import Base
from morpheo.kids.artifact import CLINICAL_DIR, V06_FILE, KidsArtifact, kids_v06_artifact
from morpheo.kids.engine import center_minutes
from morpheo.schemas.kids import (
    KidsAnswerRequestDTO,
    KidsCreateRequestDTO,
    KidsStateDTO,
    KidsStepDTO,
)

CASES_FILE = CLINICAL_DIR / "kids" / "vignettes_kids_borrador.json"
MAX_STEPS = 150
SAFETY = ("danger", "today")
# Stages that make up the sleep interview proper: protection belongs after them.
SLEEP_STAGES = frozenset(
    {"L", "BISQ", "BEARS", "COMMON", "HABITS", "CLARIFY", "TIMING", "EXPAND"}
    | {"R", "D", "N", "I", "H", "P", "E", "C", "M"}
)
# Structured answers that bring a protection check forward (kids_service).
TRIGGERS = {"harm": True, "risk": True, "can_prepare": False}
# The protocol's context flags and the reported answer each one stands for.
CONTEXT_FROM = {
    "reported_weakness": ("weak",),
    "reported_leg_symptom": ("legs",),
    "reported_self_roll": ("roll",),
}


@dataclass(frozen=True)
class Served:
    n: int
    key: str
    question_id: str
    stage: str | None
    kind: str
    text: str
    answer: str
    source: str  # case | default | story | shown | back


@dataclass
class CaseRun:
    id: str
    title: str
    origin: str  # "vignette" | "protocol"
    age_months: int
    steps: list[Served] = field(default_factory=list)
    status: str = ""
    result: dict[str, Any] = field(default_factory=dict)
    findings: list[tuple[str, str]] = field(default_factory=list)

    def find(self, kind: str, detail: str) -> None:
        self.findings.append((kind, detail))


class ScriptedStory:
    """Replays what the case says the AI would extract; never calls a model."""

    model = "scripted-case"
    region = "eu"

    def __init__(self, story: str, extracted: dict[str, Any] | None) -> None:
        self._story = story
        self._extracted = extracted or {}

    def complete(self, request: ModelRequest) -> ModelReply:
        if request.schema_name == "kids_narrative":
            first = request.text.splitlines()[0] if request.text else ""
            return ModelReply(json.dumps({"text": first.lstrip("- ")}), self.model)
        items = self._extracted.get("items", {})
        evidence = self._extracted.get("evidence", {})
        payload = {
            "safety_concern": self._extracted.get("safety_concern", "no"),
            "items": [
                {"question_id": qid, "value": value, "evidence": evidence.get(qid, self._story)}
                for qid, value in items.items()
            ],
        }
        return ModelReply(json.dumps(payload, ensure_ascii=False), self.model)


def default_answer(qid: str, age: int, art: KidsArtifact, step: KidsStepDTO) -> Any:
    """The quiet answer: no problem reported. None means "No lo sé"."""
    fixed: dict[str, Any] = {
        "respondent": "mother",
        "story": None,
        "placed": "back",
        "roll": "none",
        "night": center_minutes(age, art) or 600,
        "nap": 0,
        "waso": 0,
        "wakes": 0,
        "latency": 10,
        "perception": "none",
        "can_prepare": True,
        "opportunity": True,
        "frequency": 0,
        "days": 0,
        "diary": False,
        "lights": "21:00",
        "onset": "21:15",
        "rise": "07:30",
        "free": {
            "onset": {"status": "known", "value": "22:00"},
            "rise": {"status": "known", "value": "08:00"},
        },
        "episode": {
            "description": {"status": "unknown", "value": None},
            "duration": {"status": "unknown", "value": None},
            "after": {"status": "unknown", "value": None},
        },
        "observer": ["mother"],
        "barrier": ["none"],
        "relief": ["family"],
        "description": None,
        "support": None,
        "meds": None,
        "confirm": True,
        "danger": False,
        "today": False,
        "guardian": True,
    }
    if qid == "goal":
        return [step.options[0].id] if step.options else None
    return fixed.get(qid, False)


@contextmanager
def _service(provider: Any | None) -> Iterator[KidsService]:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield KidsService(
            session, enabled=True, v06_enabled=True, artifact=kids_v06_artifact(), provider=provider
        )


def reply_for(step: KidsStepDTO, value: Any) -> dict[str, Any]:
    if step.kind == "confirm_extraction" and step.extraction is not None:
        return {
            "decisions": [
                {"id": item.id, "decision": "confirmado", "value": None}
                for item in step.extraction.items
            ]
        }
    if step.kind == "info" or step.type == "info":
        return {"value": True}
    if isinstance(value, dict) and set(value) == {"absence"}:
        return {"absence": value["absence"]}
    if value is None:
        absences = [a.id for a in (step.ui.absences if step.ui else [])]
        return {"absence": "unknown" if "unknown" in absences or not absences else absences[0]}
    return {"value": value}


def _show(value: Any) -> str:
    if isinstance(value, dict) and "decisions" in value:
        return "kept " + ",".join(d["id"] for d in value["decisions"])
    if isinstance(value, dict) and "absence" in value:
        return f"({value['absence']})"
    return json.dumps(value.get("value"), ensure_ascii=False)


def _alert_in(text: Any, locale: str) -> bool:
    if not isinstance(text, str) or not text.strip():
        return False
    return bool({"S1", "S4"} & risk_hits(bundle(locale).artifact, text).keys())


def run_case(case: dict[str, Any], *, origin: str = "vignette") -> CaseRun:
    """Plays one case to the end and records what was served and found."""
    art = kids_v06_artifact()
    age = int(case["age"])
    answers: dict[str, Any] = dict(case.get("answers", {}))
    story = case.get("story")
    if story is not None:
        answers["story"] = story
    locale = case.get("locale", "es")
    run = CaseRun(case["id"], case.get("title", ""), origin, age)
    provider = ScriptedStory(story or "", case.get("extracted")) if story else None
    kept_from_story = set((case.get("extracted") or {}).get("items", {}))
    with _service(provider) as svc:
        try:
            state = svc.create(
                None,
                KidsCreateRequestDTO.model_validate(
                    {
                        "consentGiven": True,
                        "guardianConfirmed": True,
                        "ageMonths": age,
                        "childSex": case.get("sex", "mujer"),
                        **({"respondent": case["respondent"]} if "respondent" in case else {}),
                        "locale": locale,
                    }
                ),
            )
        except KidsRejected as rejected:
            run.status = f"rejected:{rejected.code}"
            run.find("ERROR", f"creation refused: {rejected.code}")
            return run
        state = _play(svc, state, run, answers, art, age, locale, kept_from_story)
        _close(run, state)
    _check(run, case, art, age, locale, story)
    return run


def _play(
    svc: KidsService,
    state: KidsStateDTO,
    run: CaseRun,
    answers: dict[str, Any],
    art: KidsArtifact,
    age: int,
    locale: str,
    kept_from_story: set[str],
) -> KidsStateDTO:
    for n in range(1, MAX_STEPS + 1):
        step = state.step
        if step is None:
            return state
        qid = step.question_id
        if step.kind in ("confirm_extraction", "info") or step.type == "info":
            source, value = "shown", None
        elif step.key in answers or qid in answers:
            source, value = "case", answers.get(step.key, answers.get(qid))
        else:
            source, value = "default", default_answer(qid, age, art, step)
        reply = reply_for(step, value)
        run.steps.append(
            Served(n, step.key, qid, state.stage, step.kind, step.text, _show(reply), source)
        )
        if not step.text.strip():
            run.find("BLANK", f"step {n} ({qid}) has no text")
        if step.type in ("enum", "multi_select") and not step.options and not step.ui:
            run.find("BLANK", f"step {n} ({qid}) offers no options")
        if qid in kept_from_story and step.kind == "ask" and not step.key.startswith("recheck:"):
            run.find("STORY", f"step {n} asks {qid}, already kept from the story")
        try:
            answered = svc.answer(
                state.session_id,
                None,
                KidsAnswerRequestDTO.model_validate(
                    {"key": step.key, "revision": state.revision, **reply}
                ),
                locale,
            )
        except KidsRejected as rejected:
            run.find("ERROR", f"step {n} ({qid}) refused: {rejected.code}")
            return state
        if answered is None:
            run.find("ERROR", f"step {n} ({qid}): the session was not found")
            return state
        state = answered
    run.find("ERROR", f"no end after {MAX_STEPS} steps (loop?)")
    return state


def _close(run: CaseRun, state: KidsStateDTO) -> None:
    run.status = state.status
    result = state.result
    if result is None:
        if state.step is None:
            run.find("BLANK", "the interview ended without a result")
        return
    run.result = {
        "priority": result.priority,
        "instrument": result.instrument,
        "routes": result.routes,
        "screen": result.screen,
        "pattern": result.assessment.pattern if result.assessment else None,
        "matched": result.assessment.actions.matched_ids if result.assessment else [],
        "blocked": result.blocked,
        "messages": result.messages,
        "closure": [c.id for c in result.closure],
        "narrative": result.narrative,
        "diary": result.diary_status,
    }
    if not result.messages and not result.closure and not result.narrative:
        run.find("BLANK", "the result has no message, no closure and no narrative")


def _check(
    run: CaseRun,
    case: dict[str, Any],
    art: KidsArtifact,
    age: int,
    locale: str,
    story: str | None,
) -> None:
    served = [s for s in run.steps if s.kind == "ask"]
    seen: dict[str, int] = {}
    for s in served:
        if s.question_id in seen and not s.key.startswith(("recheck:", "clarify:")):
            run.find("REPEAT", f"{s.question_id} served at {seen[s.question_id]} and {s.n}")
        seen.setdefault(s.question_id, s.n)
    _check_safety(run, case, locale, story)
    _check_age_band(run, art, age)
    _check_back(run, case)
    _check_expect(run, case.get("expect", {}))


def _check_safety(run: CaseRun, case: dict[str, Any], locale: str, story: str | None) -> None:
    extracted = case.get("extracted") or {}
    alert_at: int | None = None
    # A clear alert: the case says so, the term screen finds one, or the AI does.
    if case.get("alert") or _alert_in(story, locale) or extracted.get("safety_concern") == "si":
        alert_at = next((s.n for s in run.steps if s.question_id == "story"), None)
    for s in run.steps:
        if alert_at is not None:
            break
        value = case.get("answers", {}).get(s.question_id)
        if (s.question_id in TRIGGERS and value == TRIGGERS[s.question_id]) or (
            s.source == "case"
            and s.question_id in ("description", "support", "meds")
            and _alert_in(value, locale)
        ):
            alert_at = s.n
    first_safety = next((s for s in run.steps if s.question_id in SAFETY), None)
    if first_safety is None:
        if alert_at is not None:
            run.find("SAFETY_MISSING", f"alert at step {alert_at}, no protection question")
        return
    if alert_at is not None:
        # The confirmation screen may sit between the story and the check.
        gap = [s for s in run.steps if alert_at < s.n < first_safety.n and s.kind == "ask"]
        if first_safety.n < alert_at or gap:
            run.find(
                "SAFETY_MISSING",
                f"alert at step {alert_at}, first protection question at {first_safety.n}",
            )
        return
    later_sleep = [s for s in run.steps if s.n > first_safety.n and s.stage in SLEEP_STAGES]
    if later_sleep:
        run.find(
            "SAFETY_EARLY",
            f"{first_safety.question_id} at step {first_safety.n} before "
            f"{later_sleep[0].question_id} ({later_sleep[0].stage}) with no alert in the case",
        )


def _check_age_band(run: CaseRun, art: KidsArtifact, age: int) -> None:
    stages = {s.stage for s in run.steps}
    if "L" in stages and age >= 12:
        run.find("EXPECT", "infant safe-sleep block (L) asked at 12 months or more")
    if "BISQ" in stages and age >= 30:
        run.find("EXPECT", "BISQ asked at 30 months or more")
    if "BEARS" in stages and age < 30:
        run.find("EXPECT", "BEARS asked under 30 months")


def _check_back(run: CaseRun, case: dict[str, Any]) -> None:
    """Replays the case, goes back twice mid-way and checks where it lands."""
    asked = [s for s in run.steps if s.kind == "ask" and s.stage not in (None, "ENTRY")]
    if len(asked) < 4:
        return
    target = asked[3]  # the screen on which "Atrás" is pressed
    before = [s.question_id for s in run.steps if s.n < target.n and s.kind == "ask"]
    art = kids_v06_artifact()
    age = int(case["age"])
    answers = dict(case.get("answers", {}))
    story = case.get("story")
    if story is not None:
        answers["story"] = story
    provider = ScriptedStory(story or "", case.get("extracted")) if story else None
    with _service(provider) as svc:
        state = svc.create(
            None,
            KidsCreateRequestDTO.model_validate(
                {
                    "consentGiven": True,
                    "guardianConfirmed": True,
                    "ageMonths": age,
                    "childSex": case.get("sex", "mujer"),
                    **({"respondent": case["respondent"]} if "respondent" in case else {}),
                    "locale": case.get("locale", "es"),
                }
            ),
        )
        for s in run.steps:
            if s.n >= target.n or state.step is None:
                break
            step = state.step
            value = answers.get(step.key, answers.get(step.question_id))
            if step.key not in answers and step.question_id not in answers:
                value = default_answer(step.question_id, age, art, step)
            reply = reply_for(step, value)
            state = (
                svc.answer(
                    state.session_id,
                    None,
                    KidsAnswerRequestDTO.model_validate(
                        {"key": step.key, "revision": state.revision, **reply}
                    ),
                    case.get("locale", "es"),
                )
                or state
            )
        landed: list[str] = []
        for _ in range(2):
            state = svc.back(state.session_id, None, case.get("locale", "es")) or state
            landed.append(state.step.question_id if state.step else "-")
    previous = [qid for qid in reversed(before) if qid not in ("age", "guardian", "sex")]
    if landed[0] == landed[1] or (len(previous) >= 2 and landed != previous[:2]):
        run.find(
            "BACK",
            f"from {target.question_id}: back twice landed on {landed}, expected {previous[:2]}",
        )


def _check_expect(run: CaseRun, expect: dict[str, Any]) -> None:
    result = run.result
    asked = {s.question_id for s in run.steps if s.kind == "ask"}
    keys = {s.key for s in run.steps}
    for qid in expect.get("must_ask", []):
        if qid not in asked and qid not in keys:
            run.find("EXPECT", f"should ask {qid}")
    for qid in expect.get("must_skip", []):
        if qid in asked:
            run.find("EXPECT", f"should not ask {qid}")
    for key in ("priority", "screen", "pattern", "blocked", "instrument"):
        if key in expect and result.get(key) != expect[key]:
            run.find("EXPECT", f"{key} {result.get(key)!r}, expected {expect[key]!r}")
    if "status" in expect and run.status != expect["status"]:
        run.find("EXPECT", f"status {run.status!r}, expected {expect['status']!r}")
    for route in expect.get("routes_include", []):
        if route not in result.get("routes", []):
            run.find("EXPECT", f"route {route} missing (routes {result.get('routes')})")
    for route in expect.get("routes_exclude", []):
        if route in result.get("routes", []):
            run.find("EXPECT", f"route {route} should not open")
    if "matched_ids" in expect and result.get("matched") != expect["matched_ids"]:
        run.find("EXPECT", f"matched {result.get('matched')}, expected {expect['matched_ids']}")


def protocol_cases(path: Path = V06_FILE) -> list[dict[str, Any]]:
    """The protocol's own flow tests, as cases with the protocol's expectations."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    cases = []
    for item in raw.get("flow_tests", []):
        patch = dict(item["patch"])
        age = int(patch.pop("age", 84))
        case: dict[str, Any] = {
            "id": item["id"],
            "title": "flow_test del protocolo",
            "age": age,
            "answers": patch,
            "expect": item.get("expect", {}),
        }
        if "guardian" in patch and patch["guardian"] is not True:
            # The app always confirms the guardian before the interview starts.
            continue
        confirmed = list(item.get("confirmed_from_story") or [])
        if item.get("context"):
            # A context flag is a confirmed report in the story: replay it that way.
            confirmed += [qid for flag in item["context"] for qid in CONTEXT_FROM.get(flag, ())]
            confirmed = [qid for qid in dict.fromkeys(confirmed) if qid in patch]
        if confirmed:
            story = "Caso del protocolo: " + ", ".join(confirmed) + "."
            case["story"] = story
            case["extracted"] = {"items": {qid: patch[qid] for qid in confirmed if qid in patch}}
        cases.append(case)
    return cases


def load_cases(path: Path = CASES_FILE) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    cases: list[dict[str, Any]] = data["cases"]
    return cases


def run_all(path: Path = CASES_FILE) -> list[CaseRun]:
    runs = [run_case(case, origin="protocol") for case in protocol_cases()]
    runs += [run_case(case) for case in load_cases(path)]
    return runs


def render_text(run: CaseRun) -> str:
    lines = [f"== {run.id} ({run.origin}) {run.title} -- {run.age_months} months, {run.status}"]
    path = " > ".join(
        f"{s.question_id}{'*' if s.source == 'default' else ''}"
        for s in run.steps
        if s.kind == "ask"
    )
    lines.append(f"   path: {path}")
    r = run.result
    if r:
        lines.append(
            f"   result: {r.get('priority')} routes={r.get('routes')} screen={r.get('screen')} "
            f"pattern={r.get('pattern')} blocked={r.get('blocked')} "
            f"messages={len(r.get('messages', []))} closure={r.get('closure')}"
        )
    for kind, detail in run.findings:
        lines.append(f"   !! {kind}: {detail}")
    return "\n".join(lines)


def render_markdown(runs: list[CaseRun]) -> str:
    kinds = [
        "BLANK",
        "REPEAT",
        "STORY",
        "SAFETY_EARLY",
        "SAFETY_MISSING",
        "BACK",
        "EXPECT",
        "ERROR",
    ]
    out = [
        "# Morpheo Kids: casos de prueba del motor",
        "",
        f"Protocolo {kids_v06_artifact().version}. {len(runs)} casos "
        f"({sum(r.origin == 'protocol' for r in runs)} del propio protocolo). "
        "Respuestas marcadas con * son las por defecto (sin problema).",
        "",
        "| Tipo | Casos con hallazgo |",
        "| --- | --- |",
    ]
    for kind in kinds:
        ids = [r.id for r in runs if any(k == kind for k, _ in r.findings)]
        out.append(f"| {kind} | {len(ids)}{': ' + ', '.join(ids) if ids else ''} |")
    out += ["", "## Casos", ""]
    for run in runs:
        r = run.result
        out.append(f"### {run.id}: {run.title}")
        out.append("")
        out.append(f"- Edad: {run.age_months} meses; estado: {run.status}")
        if r:
            out.append(
                f"- Resultado: prioridad {r.get('priority')}, rutas {r.get('routes') or '-'}, "
                f"cribado {r.get('screen')}, patrón {r.get('pattern')}, bloqueo {r.get('blocked')}"
            )
            for message in r.get("messages", []):
                out.append(f"  - {message}")
        path = " > ".join(
            f"{s.question_id}{'*' if s.source == 'default' else ''}"
            for s in run.steps
            if s.kind == "ask"
        )
        out.append(f"- Recorrido: {path}")
        for kind, detail in run.findings:
            out.append(f"- **{kind}**: {detail}")
        out.append("")
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--case")
    parser.add_argument("--file", type=Path, default=CASES_FILE)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--report", type=Path)
    args = parser.parse_args(argv)
    runs = run_all(args.file)
    if args.case:
        runs = [r for r in runs if r.id == args.case]
    if args.report:
        args.report.write_text(render_markdown(runs), encoding="utf-8")
    if args.json:
        print(json.dumps([asdict(r) for r in runs], ensure_ascii=False, indent=2))
    else:
        for run in runs:
            print(render_text(run))
    flagged = sum(1 for r in runs if r.findings)
    print(f"\n{len(runs)} cases, {flagged} with findings", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
