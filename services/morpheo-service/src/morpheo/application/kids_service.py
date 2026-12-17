"""Kids interview service: store an answer, return the engine's next step.

The engine decides every question, route, and urgency. This service checks the
answer shape, keeps the session revision, and may ask a model to propose
readings of free text. Nothing the model says reaches the rules until the
caregiver keeps it.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Literal

from sqlalchemy.orm import Session

from morpheo.ai.provider import Provider
from morpheo.infrastructure.models import KidsSession
from morpheo.kids.ai import extract_text, rephrase_lines
from morpheo.kids.answers import parse_answer
from morpheo.kids.artifact import KidsArtifact, Question, kids_artifact
from morpheo.kids.engine import Snapshot, evaluate
from morpheo.kids.interview import SUMMARY, KidsStep, next_question
from morpheo.kids.locales import closure_text, option_label, question_text, ui_text
from morpheo.kids.summary import family_lines
from morpheo.repositories.kids import KidsRepository
from morpheo.schemas.kids import (
    KidsAnswerRequestDTO,
    KidsClosureDTO,
    KidsCreateRequestDTO,
    KidsDecisionDTO,
    KidsExtractionDTO,
    KidsExtractionItemDTO,
    KidsOptionDTO,
    KidsResultDTO,
    KidsRewindRequestDTO,
    KidsStateDTO,
    KidsStepDTO,
)

logger = logging.getLogger("morpheo.kids")
_STOP = frozenset({"U0", "U1"})
_NOT_PROPOSED = frozenset({"danger", "today", "age", "guardian", "safe", "confirm"})


class KidsRejected(ValueError):
    """The answer or the session cannot be accepted. ``code`` is the reason."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class KidsService:
    def __init__(
        self,
        session: Session,
        *,
        enabled: bool,
        artifact: KidsArtifact | None = None,
        provider: Provider | None = None,
    ) -> None:
        self._repo = KidsRepository(session)
        self._enabled = enabled
        self._artifact = artifact or kids_artifact()
        self._provider = provider

    def create(self, owner_id: str | None, body: KidsCreateRequestDTO) -> KidsStateDTO:
        self._require_enabled()
        if not body.consent_given or not body.guardian_confirmed:
            raise KidsRejected("guardian_required")
        if body.age_months >= self._artifact.adult_min_months:
            raise KidsRejected("adult_handoff")
        art = self._artifact
        row = self._repo.create(
            owner_id,
            content_version=art.version,
            content_sha256=art.sha256,
            locale=body.locale,
        )
        self._repo.add_answer(row, "age", "known", body.age_months, "caregiver")
        self._repo.add_answer(row, "guardian", "known", True, "caregiver")
        self._repo.audit(
            row.id,
            "kids.session.created",
            {"contentVersion": art.version, "contentSha256": art.sha256, "locale": body.locale},
        )
        logger.info("kids.session.created", extra={"kidsEvent": {"sessionId": row.id}})
        return self._state(row, body.locale)

    def state(self, session_id: str, actor_id: str | None, locale: str) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id)
        if row is None:
            return None
        return self._state(row, locale or row.locale)

    def answer(
        self, session_id: str, actor_id: str | None, body: KidsAnswerRequestDTO, locale: str
    ) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id)
        if row is None:
            return None
        if row.revision != body.revision:
            if row.revision == body.revision + 1 and self._retry(row, body.key):
                return self._state(row, locale or row.locale)
            raise KidsRejected("revision_conflict")
        answers = self._clinical(row)
        step = self._current(row, answers)
        if step is None or body.key != step.key:
            raise KidsRejected("not_the_current_step")
        if step.kind == "confirm_extraction":
            self._confirm(row, answers, body.decisions or [])
        elif step.kind == "revise":
            self._revise(row, body.value)
        elif step.kind == "info":
            self._repo.add_answer(row, SUMMARY, "known", True, "caregiver")
        else:
            self._store_clinical(row, step, body)
        self._finish_if_needed(row)
        self._repo.audit(row.id, "kids.answer.recorded", {"questionId": body.key})
        logger.info(
            "kids.answer.recorded",
            extra={"kidsEvent": {"sessionId": row.id, "questionId": body.key}},
        )
        return self._state(row, locale or row.locale)

    def back(self, session_id: str, actor_id: str | None, locale: str) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id)
        if row is None:
            return None
        preserved = {"age", "guardian"}
        rows = [item for item in self._repo.answers(row.id) if item.question_id not in preserved]
        if rows:
            self._repo.delete_from(row, rows[-1].id)
        elif row.pending_json is not None:
            self._repo.set_pending(row, None)
        return self._state(row, locale or row.locale)

    def rewind(
        self, session_id: str, actor_id: str | None, body: KidsRewindRequestDTO, locale: str
    ) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id)
        if row is None:
            return None
        if row.revision != body.revision:
            raise KidsRejected("revision_conflict")
        found = next(
            (item for item in self._repo.answers(row.id) if item.question_id == body.key), None
        )
        if found is None:
            raise KidsRejected("not_answered")
        self._repo.delete_from(row, found.id)
        return self._state(row, locale or row.locale)

    # --- steps ---

    def _store_clinical(self, row: KidsSession, step: KidsStep, body: KidsAnswerRequestDTO) -> None:
        question = self._artifact.question(step.question_id)
        parsed = parse_answer(question, body.value, body.absence)
        if isinstance(parsed, str):
            raise KidsRejected(parsed)
        status, value = parsed
        self._repo.add_answer(row, step.question_id, status, value, "caregiver")
        if question.kind == "text" and status == "known" and isinstance(value, str):
            self._propose(row, step.question_id, value)

    def _propose(self, row: KidsSession, source: str, text: str) -> None:
        if self._provider is None:
            return
        answers = self._clinical(row)
        targets = tuple(
            question
            for question in self._artifact.questions.values()
            if question.kind in {"bool", "enum"}
            and question.id not in answers
            and question.id not in _NOT_PROPOSED
        )
        found = extract_text(self._provider, text, targets)
        if found is None:
            return
        if found.safety_concern in {"si", "dudoso"}:
            self._clear_question(row, "danger")
        if not found.items:
            return
        self._repo.set_pending(
            row,
            {
                "source": source,
                "safetyConcern": found.safety_concern,
                "items": [
                    {"questionId": item.question_id, "value": item.value, "evidence": item.evidence}
                    for item in found.items
                ],
            },
        )

    def _confirm(
        self, row: KidsSession, answers: dict[str, Any], decisions: list[KidsDecisionDTO]
    ) -> None:
        pending = _pending(row)
        if pending is None:
            raise KidsRejected("not_the_current_step")
        by_id = {item["questionId"]: item for item in pending["items"]}
        if {decision.id for decision in decisions} != set(by_id):
            raise KidsRejected("invalid_value")
        for decision in decisions:
            item = by_id[decision.id]
            if decision.decision == "quitado" or item["questionId"] in answers:
                continue
            question = self._artifact.question(item["questionId"])
            raw = item["value"] if decision.decision == "confirmado" else decision.value
            parsed = parse_answer(question, raw, None)
            if isinstance(parsed, str):
                raise KidsRejected(parsed)
            status, value = parsed
            source = "ai_confirmed" if decision.decision == "confirmado" else "ai_corrected"
            self._repo.add_answer(row, question.id, status, value, source)
            answers[question.id] = value
        row.pending_json = None
        row.revision += 1
        self._repo.set_pending(row, None)

    def _revise(self, row: KidsSession, value: Any) -> None:
        if not isinstance(value, str):
            raise KidsRejected("invalid_value")
        found = next(
            (item for item in self._repo.answers(row.id) if item.question_id == value), None
        )
        if found is None or value in {"age", "guardian"}:
            raise KidsRejected("not_answered")
        self._repo.delete_from(row, found.id)

    def _clear_question(self, row: KidsSession, question_id: str) -> None:
        found = next(
            (item for item in self._repo.answers(row.id) if item.question_id == question_id),
            None,
        )
        if found is not None:
            self._repo.delete_one(row, found.id)

    def _finish_if_needed(self, row: KidsSession) -> None:
        answers = self._clinical(row)
        step = self._current(row, answers)
        snapshot = evaluate(answers, self._artifact)
        if step is not None:
            if row.status != "open":
                self._repo.set_status(row, "open")
            return
        status = (
            "blocked"
            if snapshot.blocked
            else "stopped"
            if snapshot.priority in _STOP
            else "finished"
        )
        self._repo.set_status(row, status)
        if status == "finished" and not row.narrative_done and snapshot.priority not in _STOP:
            text = None
            if self._provider is not None:
                text = rephrase_lines(
                    self._provider,
                    family_lines(self._artifact, snapshot, answers, row.locale),
                    row.locale,
                )
            self._repo.set_narrative(row, text)

    def _current(self, row: KidsSession, answers: dict[str, Any]) -> KidsStep | None:
        pending = _pending(row)
        # An explicit or unclear danger in free text only adds the safety question.
        if pending and pending.get("safetyConcern") in {"si", "dudoso"} and "danger" not in answers:
            return KidsStep("danger", "danger", "ask")
        if pending is not None:
            return KidsStep("confirm_extraction", "confirm_extraction", "confirm_extraction")
        return next_question(answers, self._artifact)

    def _state(self, row: KidsSession, locale: str) -> KidsStateDTO:
        locale = locale if locale in {"es", "en", "ca", "fr"} else row.locale
        answers = self._clinical(row)
        snapshot = evaluate(answers, self._artifact)
        step = self._current(row, answers)
        done = step is None
        return KidsStateDTO(
            session_id=row.id,
            status=_status(row, snapshot, done),
            revision=row.revision,
            population="kids",
            instrument=_instrument(snapshot.instrument),
            stage=None if step is None else _stage(self._artifact, step.question_id),
            step=None if step is None else self._step_dto(row, step, answers, snapshot, locale),
            result=None if not done else self._result(row, snapshot, answers, locale),
            urgent_help=ui_text("urgent", locale),
        )

    def _step_dto(
        self,
        row: KidsSession,
        step: KidsStep,
        answers: dict[str, Any],
        snapshot: Snapshot,
        locale: str,
    ) -> KidsStepDTO:
        if step.kind == "confirm_extraction":
            return self._confirm_step(row, locale)
        if step.kind == "info":
            lines = family_lines(self._artifact, snapshot, answers, locale)
            return _bare(step.key, "info", "info", "\n\n".join(lines), allow_absence=False)
        if step.kind == "revise":
            options = [
                KidsOptionDTO(
                    id=item.question_id,
                    label=question_text(
                        self._artifact.question(item.question_id), locale, _age(answers)
                    ),
                )
                for item in self._repo.answers(row.id)
                if item.question_id not in {"age", "guardian", SUMMARY}
                and item.question_id in self._artifact.questions
            ]
            return _bare(
                step.key,
                "revise",
                "enum",
                ui_text("summary", locale),
                options=options,
                allow_absence=False,
            )
        question = self._artifact.question(step.question_id)
        age = _age(answers)
        options = [
            KidsOptionDTO(id=option, label=option_label(question.id, option, locale))
            for option in question.options
        ]
        return KidsStepDTO(
            key=step.key,
            question_id=question.id,
            kind="ask",
            type=question.kind,
            text=question_text(question, locale, age),
            options=options,
            minimum=question.minimum,
            maximum=question.maximum,
            unit=question.unit,
            allow_absence=question.id not in {"age", "guardian"},
            extraction=None,
        )

    def _confirm_step(self, row: KidsSession, locale: str) -> KidsStepDTO:
        pending = _pending(row) or {"source": "", "items": []}
        items: list[KidsExtractionItemDTO] = []
        for item in pending["items"]:
            question = self._artifact.question(str(item["questionId"]))
            items.append(
                KidsExtractionItemDTO(
                    id=question.id,
                    question=question_text(question, locale, None),
                    answer=_display(question, item["value"], locale),
                    evidence=str(item["evidence"]),
                )
            )
        intro = ui_text("summary", locale)
        return KidsStepDTO(
            key="confirm_extraction",
            question_id="confirm_extraction",
            kind="confirm_extraction",
            type="info",
            text=intro,
            options=[],
            minimum=None,
            maximum=None,
            unit=None,
            allow_absence=False,
            extraction=KidsExtractionDTO(source=str(pending.get("source", "")), items=items),
        )

    def _result(
        self, row: KidsSession, snapshot: Snapshot, answers: dict[str, Any], locale: str
    ) -> KidsResultDTO:
        return KidsResultDTO(
            version=snapshot.version,
            content_sha256=self._artifact.sha256,
            instrument=_instrument(snapshot.instrument),
            priority=_priority(snapshot.priority),
            completeness="UX" if snapshot.completeness != "complete" else "complete",
            screen=snapshot.screen,
            routes=list(snapshot.routes),
            messages=family_lines(self._artifact, snapshot, answers, locale),
            narrative=row.narrative,
            closure=[
                KidsClosureDTO(
                    id=rule.id,
                    kind=rule.kind,
                    text=closure_text(rule.id, rule.text, locale),
                )
                for rule in snapshot.closure
            ],
            diary_status=snapshot.diary,
            confirmed=snapshot.confirmed,
            handoff="adult" if snapshot.handoff == "adult" else None,
            blocked=snapshot.blocked,
            clinical_status="pending_pediatric_review",
            limits=ui_text("limits", locale),
            criterion_f="pending",
            etiology="undetermined",
        )

    def _clinical(self, row: KidsSession) -> dict[str, Any]:
        answers: dict[str, Any] = {}
        for item in self._repo.answers(row.id):
            if item.question_id not in self._artifact.questions and item.question_id != SUMMARY:
                continue
            if item.status != "known" or item.value_json is None:
                answers[item.question_id] = None
            else:
                answers[item.question_id] = json.loads(item.value_json)
        return answers

    def _owned(self, session_id: str, actor_id: str | None) -> KidsSession | None:
        row = self._repo.get(session_id)
        if row is None or (row.owner_id is not None and row.owner_id != actor_id):
            return None
        return row

    def _retry(self, row: KidsSession, key: str) -> bool:
        rows = self._repo.answers(row.id)
        return bool(rows) and rows[-1].question_id == key

    def _require_enabled(self) -> None:
        if not self._enabled:
            raise KidsRejected("kids_disabled")


def _pending(row: KidsSession) -> dict[str, Any] | None:
    if row.pending_json is None:
        return None
    loaded = json.loads(row.pending_json)
    return loaded if isinstance(loaded, dict) else None


def _age(answers: dict[str, Any]) -> int | None:
    raw = answers.get("age")
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    return None


def _display(question: Question, value: Any, locale: str) -> str:
    if question.kind == "enum" and isinstance(value, str):
        return option_label(question.id, value, locale)
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


def _bare(
    key: str,
    kind: Literal["ask", "info", "confirm_extraction", "revise"],
    answer_type: Literal["bool", "int", "number", "min", "clock", "text", "enum", "info"],
    text: str,
    *,
    options: list[KidsOptionDTO] | None = None,
    allow_absence: bool,
) -> KidsStepDTO:
    return KidsStepDTO(
        key=key,
        question_id=key,
        kind=kind,
        type=answer_type,
        text=text,
        options=options or [],
        minimum=None,
        maximum=None,
        unit=None,
        allow_absence=allow_absence,
        extraction=None,
    )


def _stage(artifact: KidsArtifact, question_id: str) -> str | None:
    if question_id in {SUMMARY, "revise", "confirm_extraction"}:
        return "END"
    groups = artifact.question_groups.get(question_id, ())
    return groups[0] if groups else None


def _status(row: KidsSession, snapshot: Snapshot, done: bool) -> str:
    if not done:
        return "open"
    if snapshot.blocked:
        return "blocked"
    if snapshot.priority in _STOP:
        return "stopped"
    return "finished"


def _instrument(value: str | None) -> Any:
    if value in {"BISQ", "BEARS", "adult"}:
        return value
    return None


def _priority(value: str | None) -> Any:
    if value in {"U0", "U1", "U2", "U3", "U4"}:
        return value
    return None
