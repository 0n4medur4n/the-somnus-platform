"""Kids interview service: store an answer, return the engine's next step.

The engine decides every question, route, and urgency. This service checks the
answer shape, keeps the session revision, and may ask a model to propose
readings of free text. Nothing the model says reaches the rules until the
caregiver keeps it.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict
from datetime import UTC, timedelta
from typing import Any, Literal

from sqlalchemy.orm import Session

from morpheo.ai.provider import Provider
from morpheo.funnel.interview import risk_hits
from morpheo.funnel.locales import bundle
from morpheo.infrastructure.models import KidsSession
from morpheo.kids.ai import extract_text, rephrase_lines
from morpheo.kids.answers import parse_answer, parse_text
from morpheo.kids.artifact import (
    V06_ARTIFACT_FILES,
    KidsArtifact,
    Question,
    kids_artifact,
    kids_v06_artifact,
)
from morpheo.kids.diary_v06 import KidsDiaryError, parse_diary_day, review_diary
from morpheo.kids.engine import Snapshot, evaluate
from morpheo.kids.eval import SessionEval
from morpheo.kids.interview import SUMMARY, KidsStep, next_question
from morpheo.kids.locales import closure_text, option_label, question_text, ui_text
from morpheo.kids.summary import family_lines, notices
from morpheo.kids.v06_ui import adaptive_options, adaptive_ui
from morpheo.repositories.kids import KidsRepository
from morpheo.schemas.kids import (
    KidsActionsDTO,
    KidsAnswerRequestDTO,
    KidsAssessmentDTO,
    KidsClosureDTO,
    KidsCreateRequestDTO,
    KidsDecisionDTO,
    KidsDiaryEntryDTO,
    KidsDiaryStateDTO,
    KidsExtractionDTO,
    KidsExtractionInputDTO,
    KidsExtractionItemDTO,
    KidsOptionDTO,
    KidsReasonDTO,
    KidsResultDTO,
    KidsRewindRequestDTO,
    KidsStateDTO,
    KidsStepDTO,
)

logger = logging.getLogger("morpheo.kids")
_STOP = frozenset({"U0", "U1"})
_NOT_PROPOSED = frozenset({"danger", "today", "age", "guardian", "safe", "confirm"})
_V06_NOT_PROPOSED = _NOT_PROPOSED | {
    "sex",
    "respondent",
    "observer",
    "can_prepare",
    "diary",
    "harm",
    "goal",
}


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
        v06_enabled: bool = False,
        artifact: KidsArtifact | None = None,
        provider: Provider | None = None,
    ) -> None:
        self._repo = KidsRepository(session)
        self._enabled = enabled
        self._default_artifact = artifact or (
            kids_v06_artifact() if v06_enabled else kids_artifact()
        )
        self._artifact = self._default_artifact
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
        if body.child_sex is not None:
            sex = body.child_sex
            status = sex if sex in ("unknown", "declined") else "known"
            self._repo.add_answer(
                row, "sex", status, sex if status == "known" else None, "caregiver", advance=False
            )
        respondent = art.questions.get("respondent")
        if body.respondent is not None and respondent is not None:
            if body.respondent not in respondent.options:
                raise KidsRejected("invalid_value")
            # Answered at the start with the guardian confirmation: not asked again.
            self._repo.add_answer(
                row, "respondent", "known", body.respondent, "caregiver", advance=False
            )
        self._repo.audit(
            row.id,
            "kids.session.created",
            {"contentVersion": art.version, "contentSha256": art.sha256, "locale": body.locale},
        )
        logger.info("kids.session.created", extra={"kidsEvent": {"sessionId": row.id}})
        state = self._state(row, body.locale)
        self._repo.commit()
        return state

    def state(self, session_id: str, actor_id: str | None, locale: str) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id)
        if row is None:
            return None
        return self._state(row, locale or row.locale)

    def answer(
        self, session_id: str, actor_id: str | None, body: KidsAnswerRequestDTO, locale: str
    ) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id, lock=True)
        if row is None:
            return None
        if row.revision != body.revision:
            if row.revision == body.revision + 1 and self._retry(row, body):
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
            if self._artifact.stages and body.value is not True:
                raise KidsRejected("invalid_value")
            self._repo.add_answer(row, SUMMARY, "known", True, "caregiver")
        else:
            self._store_clinical(row, step, body)
        self._finish_if_needed(row)
        self._repo.audit(
            row.id,
            "kids.answer.recorded",
            {
                "questionId": step.question_id,
                "stage": step.stage,
                "applicability": "applicable",
                "reason": step.kind,
                "answerRevision": row.revision,
                "source": "caregiver",
                "contentVersion": row.content_version,
                "contentSha256": row.content_sha256,
            },
        )
        logger.info(
            "kids.answer.recorded",
            extra={"kidsEvent": {"sessionId": row.id, "questionId": body.key}},
        )
        state = self._state(row, locale or row.locale)
        self._repo.commit()
        return state

    def back(self, session_id: str, actor_id: str | None, locale: str) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id, lock=True)
        if row is None:
            return None
        # The start screen's answers: the app goes back to that screen for them.
        preserved = {"age", "guardian", "sex", "respondent"}
        if self._artifact.stages:
            saved = self._latest(row)
            editable = [
                qid for qid in saved if qid not in preserved and qid in self._artifact.questions
            ]
            # Already going back to a question: the next "back" is the one before it.
            correcting = (_pending(row) or {}).get("correction")
            if correcting in editable:
                editable = editable[: editable.index(correcting)]
            if row.status != "stopped" and editable:
                self._correct(row, editable[-1])
        else:
            rows = [
                item for item in self._repo.answers(row.id) if item.question_id not in preserved
            ]
            if rows:
                self._repo.delete_from(row, rows[-1].id)
            elif row.pending_json is not None:
                self._repo.set_pending(row, None)
        state = self._state(row, locale or row.locale)
        self._repo.commit()
        return state

    def rewind(
        self, session_id: str, actor_id: str | None, body: KidsRewindRequestDTO, locale: str
    ) -> KidsStateDTO | None:
        row = self._owned(session_id, actor_id, lock=True)
        if row is None:
            return None
        if row.revision != body.revision:
            raise KidsRejected("revision_conflict")
        if self._artifact.stages:
            if row.status == "stopped":
                raise KidsRejected("not_the_current_step")
            self._correct(row, body.key)
            state = self._state(row, locale or row.locale)
            self._repo.commit()
            return state
        found = next(
            (item for item in self._repo.answers(row.id) if item.question_id == body.key), None
        )
        if found is None:
            raise KidsRejected("not_answered")
        self._repo.delete_from(row, found.id)
        state = self._state(row, locale or row.locale)
        self._repo.commit()
        return state

    def diary(self, session_id: str, actor_id: str | None) -> KidsDiaryStateDTO | None:
        row = self._owned(session_id, actor_id)
        if row is None:
            return None
        self._require_diary(row)
        return self._diary_state(row)

    def record_diary(
        self, session_id: str, actor_id: str | None, entry: KidsDiaryEntryDTO
    ) -> KidsDiaryStateDTO | None:
        row = self._owned(session_id, actor_id, lock=True)
        if row is None:
            return None
        self._require_diary(row)
        notes: dict[str, str] = {}
        for note_id, text in entry.notes.items():
            parsed = parse_text(text, 500)
            if isinstance(parsed, str):
                raise KidsRejected(parsed)
            notes[note_id] = str(parsed[1])
        payload = entry.model_dump()
        payload["notes"] = notes
        try:
            parse_diary_day(payload)
        except KidsDiaryError as exc:
            raise KidsRejected("invalid_value") from exc
        key = f"diary:{entry.local_date}"
        previous = self._latest(row).get(key)
        if previous is None or json.loads(previous.value_json) != payload:
            self._repo.add_answer(
                row, key, "known", payload, "caregiver", advance=False, reopen=False
            )
            self._repo.audit(
                row.id,
                "kids.diary.day.recorded",
                {
                    "source": "caregiver",
                    "contentVersion": row.content_version,
                    "contentSha256": row.content_sha256,
                },
            )
        try:
            state = self._diary_state(row)
        except KidsDiaryError as exc:
            raise KidsRejected("invalid_value") from exc
        self._repo.commit()
        return state

    def _require_diary(self, row: KidsSession) -> None:
        if (
            not self._artifact.stages
            or row.status != "finished"
            or self._evaluate(row, self._clinical(row)).diary != "accepted"
        ):
            raise KidsRejected("diary_unavailable")

    def _diary_state(self, row: KidsSession) -> KidsDiaryStateDTO:
        rows = self._latest(row)
        entries = [
            json.loads(rows[key].value_json) for key in sorted(rows) if key.startswith("diary:")
        ]
        review = review_diary(
            [parse_diary_day(entry) for entry in entries],
            target=self._artifact.diary_target,
            minimum=self._artifact.diary_minimum,
        )
        return KidsDiaryStateDTO.model_validate({"entries": entries, "review": asdict(review)})

    # --- steps ---

    def _store_clinical(self, row: KidsSession, step: KidsStep, body: KidsAnswerRequestDTO) -> None:
        question = self._artifact.question(step.question_id)
        if question.ui:
            self._store_adaptive(row, step, question, body)
            return
        parsed = parse_answer(question, body.value, body.absence)
        if isinstance(parsed, str):
            raise KidsRejected(parsed)
        status, value = parsed
        self._repo.add_answer(row, step.question_id, status, value, "caregiver")
        if question.kind == "text" and status == "known" and isinstance(value, str):
            self._propose(row, step.question_id, value)

    def _store_adaptive(
        self, row: KidsSession, step: KidsStep, question: Question, body: KidsAnswerRequestDTO
    ) -> None:
        answers = self._clinical(row)
        snapshot = self._evaluate(row, answers)
        options = self._goal_ids(snapshot) if question.id == "goal" else ()
        parsed = parse_answer(question, body.value, body.absence, dynamic_options=options)
        if isinstance(parsed, str):
            raise KidsRejected(parsed)
        status, value = parsed
        qid = question.id
        if qid in {"night", "nap"} and type(value) is int:
            other = answers.get("nap" if qid == "night" else "night")
            if type(other) is int and value + other > 1440:
                raise KidsRejected("invalid_value")
        detail = self._parse_detail(question, status, value, body.detail)
        pending = _pending(row) or {}
        if pending.get("correction") == qid:
            saved = self._latest(row)
            affected = {f"detail:{qid}", f"evidence:{qid}"}
            if qid == "story":
                affected.update(key for key, item in saved.items() if item.source.startswith("ai_"))
            for key in affected & saved.keys():
                self._repo.add_answer(row, key, "superseded", None, "correction", advance=False)
        self._repo.add_answer(row, qid, status, value, "caregiver")
        if detail is not None:
            self._repo.add_answer(row, f"detail:{qid}", "known", detail, "caregiver", advance=False)
        if qid == "diary" and value is True and "diary_task" not in self._latest(row):
            self._repo.add_answer(row, "diary_task", "known", True, "system", advance=False)
        if step.key.startswith("recheck:"):
            pending["recheck"] = pending["recheck"][1:]
            self._repo.set_pending(row, {k: v for k, v in pending.items() if v} or None)
            return
        if step.key.startswith("clarify:"):
            self._repo.add_answer(row, step.key, "known", True, "system", advance=False)
        if pending.get("correction") == qid:
            pending.pop("correction")
            self._repo.set_pending(row, pending or None)
            self._retire_inapplicable(row)
        if qid == "harm" and value is True:
            self._trigger_recheck(row, ["danger"])
        elif (qid == "risk" and value is True) or (qid == "can_prepare" and value is False):
            self._trigger_recheck(row, ["danger", "today"])
        if qid == "story" and status == "known" and isinstance(value, str):
            self._propose(row, qid, value)
        if "SAFETY" in self._artifact.groups:
            self._check_reported_risk(row, question, value, detail)

    def _check_reported_risk(
        self, row: KidsSession, question: Question, value: Any, detail: str | None
    ) -> None:
        """Use Morpheo's text screen to ask the pediatric check, never to answer it."""
        texts = [detail] if detail else []
        if question.kind == "text" and isinstance(value, str):
            texts.append(value)
        elif question.kind == "object" and isinstance(value, dict) and question.ui is not None:
            for field in question.ui.fields:
                item = value.get(field.id)
                if field.component == "textarea" and item and isinstance(item["value"], str):
                    texts.append(item["value"])
        if texts and {"S1", "S4"} & risk_hits(bundle(row.locale).artifact, "\n".join(texts)).keys():
            self._trigger_recheck(row, ["danger", "today"])

    @staticmethod
    def _parse_detail(
        question: Question, status: str, value: Any, detail: str | None
    ) -> str | None:
        if detail is None:
            return None
        config = question.ui.other_detail if question.ui else None
        if (
            config is None
            or status != "known"
            or not (value == "other" or (isinstance(value, list) and "other" in value))
        ):
            raise KidsRejected("invalid_value")
        parsed = parse_text(detail, config.max_length)
        if isinstance(parsed, str):
            raise KidsRejected(parsed)
        return str(parsed[1])

    def _trigger_recheck(self, row: KidsSession, ids: list[str]) -> None:
        pending = _pending(row) or {}
        self._repo.set_pending(row, {**pending, "recheck": ids})

    def _propose(self, row: KidsSession, source: str, text: str) -> None:
        if self._provider is None:
            return
        answers = self._clinical(row)
        adaptive = bool(self._artifact.stages)
        excluded = _V06_NOT_PROPOSED if adaptive else _NOT_PROPOSED
        kinds = {"bool", "enum", "int", "min", "number"} if adaptive else {"bool", "enum"}
        ev = SessionEval(self._artifact, answers, self._context(row))
        contextual = {"roll", "legs", "weak", "development"}
        targets = tuple(
            question
            for question in self._artifact.questions.values()
            if question.kind in kinds
            and question.id not in answers
            and question.id not in excluded
            and (
                not adaptive or question.id in contextual or ev.applicability(question).kind != "na"
            )
        )
        found = extract_text(self._provider, text, targets)
        if found is None:
            return
        if adaptive:
            items = {
                item.question_id: {
                    "questionId": item.question_id,
                    "value": item.value,
                    "evidence": item.evidence,
                }
                for item in found.items
                if item.question_id not in contextual
                or (item.value is True or item.value in ("attempt", "one", "both"))
            }
            if "concern" in items:
                potential = {**answers, **{qid: item["value"] for qid, item in items.items()}}
                initial = SessionEval(self._artifact, potential, self._context(row)).derived(
                    "initial_signal"
                )
                if items["concern"]["value"] is not True or initial.is_true:
                    items.pop("concern")
            if items:
                self._repo.set_pending(row, {"source": source, "items": list(items.values())})
            if found.safety_concern == "si" or (
                found.safety_concern == "dudoso" and "SAFETY" not in self._artifact.groups
            ):
                self._trigger_recheck(row, ["danger", "today"])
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
        if len(decisions) != len(by_id) or {decision.id for decision in decisions} != set(by_id):
            raise KidsRejected("invalid_value")
        accepted: list[tuple[str, str, Any, str, str]] = []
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
            accepted.append((question.id, status, value, source, item["evidence"]))
            answers[question.id] = value
        if self._artifact.stages:
            night, nap = answers.get("night"), answers.get("nap")
            if type(night) is int and type(nap) is int and night + nap > 1440:
                raise KidsRejected("invalid_value")
        for qid, status, value, source, evidence in accepted:
            adaptive = bool(self._artifact.stages)
            self._repo.add_answer(row, qid, status, value, source, advance=not adaptive)
            if adaptive:
                self._repo.add_answer(
                    row, f"evidence:{qid}", "known", evidence, source, advance=False
                )
        row.pending_json = None
        row.revision += 1
        self._repo.set_pending(row, None)

    def _revise(self, row: KidsSession, value: Any) -> None:
        if not isinstance(value, str):
            raise KidsRejected("invalid_value")
        if self._artifact.stages:
            self._correct(row, value)
            return
        found = next(
            (item for item in self._repo.answers(row.id) if item.question_id == value), None
        )
        if found is None or value in {"age", "guardian"}:
            raise KidsRejected("not_answered")
        self._repo.delete_from(row, found.id)

    def _correct(self, row: KidsSession, qid: str) -> None:
        saved = self._latest(row)
        if qid not in self._artifact.questions or qid not in saved or qid == "confirm":
            raise KidsRejected("not_answered")
        self._repo.add_answer(row, f"revising:{qid}", "known", True, "correction")
        for key in {SUMMARY, "confirm"} & saved.keys():
            self._repo.add_answer(row, key, "superseded", None, "correction", advance=False)
        self._repo.set_pending(row, {"correction": qid})
        self._repo.audit(
            row.id,
            "kids.answer.corrected",
            {
                "questionId": qid,
                "answerRevision": row.revision,
                "source": "caregiver",
            },
        )

    def _retire_inapplicable(self, row: KidsSession) -> None:
        answers = self._clinical(row)
        ev = SessionEval(self._artifact, answers, self._context(row))
        for qid in answers.keys() & self._artifact.questions.keys():
            applicable = ev.applicability(self._artifact.question(qid))
            if applicable.is_false or applicable.kind == "na":
                self._repo.add_answer(row, qid, "superseded", None, "inapplicable", advance=False)
                self._repo.audit(
                    row.id,
                    "kids.answer.excluded",
                    {
                        "questionId": qid,
                        "answerRevision": row.revision,
                        "applicability": "not_applicable",
                        "skippedReason": "condition",
                    },
                )
        if "goal" in answers and answers["goal"] is not None:
            active = self._goal_ids(self._evaluate(row, self._clinical(row)))
            if any(goal not in active for goal in answers["goal"]):
                self._repo.add_answer(
                    row, "goal", "superseded", None, "inapplicable", advance=False
                )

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
        snapshot = self._evaluate(row, answers)
        if step is not None:
            if row.status != "open":
                self._repo.set_status(row, "open")
            return
        status = (
            "stopped"
            if snapshot.priority in _STOP
            else "blocked"
            if snapshot.blocked
            else "finished"
        )
        self._repo.set_status(row, status)
        if self._artifact.stages:
            self._audit_resolution(row, answers, snapshot)
        if status == "finished" and not row.narrative_done and snapshot.priority not in _STOP:
            text = None
            if self._provider is not None:
                text = rephrase_lines(
                    self._provider,
                    family_lines(self._artifact, snapshot, answers, row.locale),
                    row.locale,
                )
            self._repo.set_narrative(row, text)

    def _audit_resolution(
        self, row: KidsSession, answers: dict[str, Any], snapshot: Snapshot
    ) -> None:
        ev = SessionEval(self._artifact, answers, self._context(row))
        skipped: list[dict[str, Any]] = []
        seen: set[str] = set()
        for stage in self._artifact.stages:
            for qid in self._artifact.groups[stage.id]:
                if qid in seen:
                    continue
                seen.add(qid)
                question = self._artifact.question(qid)
                applies = ev.applicability(question)
                if qid in answers and applies.is_true:
                    continue
                if snapshot.priority in _STOP or snapshot.blocked or snapshot.handoff:
                    reason = "interrupted"
                elif applies.kind in {"not_asked", "unknown"}:
                    reason = "unresolved_prerequisite"
                else:
                    reason = "condition"
                skipped.append(
                    {
                        "questionId": qid,
                        "stage": stage.id,
                        "applicability": applies.kind,
                        "reason": "scheduler",
                        "skippedReason": reason,
                        "source": "protocol",
                        "answerRevision": row.revision,
                    }
                )
        self._repo.audit(
            row.id,
            "kids.session.resolved",
            {
                "contentVersion": row.content_version,
                "contentSha256": row.content_sha256,
                "questions": skipped,
            },
        )

    def _current(self, row: KidsSession, answers: dict[str, Any]) -> KidsStep | None:
        pending = _pending(row)
        if self._artifact.stages:
            if answers.get("danger") is True or answers.get("today") is True:
                return None
            if pending and pending.get("recheck"):
                qid = str(pending["recheck"][0])
                stage = _stage(self._artifact, qid)
                return KidsStep(f"recheck:{qid}", qid, "ask", stage)
            if pending and pending.get("correction"):
                qid = str(pending["correction"])
                return KidsStep(qid, qid, "ask", _stage(self._artifact, qid))
            snapshot = self._evaluate(row, answers)
            if snapshot.priority in _STOP or snapshot.blocked or snapshot.handoff:
                return None
            if pending and pending.get("items"):
                return KidsStep(
                    "confirm_extraction", "confirm_extraction", "confirm_extraction", "ENTRY"
                )
            step = next_question(answers, self._artifact, self._context(row))
            return self._clarification(row, answers, step, snapshot) or step
        # An explicit or unclear danger in free text only adds the safety question.
        if pending and pending.get("safetyConcern") in {"si", "dudoso"} and "danger" not in answers:
            return KidsStep("danger", "danger", "ask")
        if pending is not None:
            return KidsStep("confirm_extraction", "confirm_extraction", "confirm_extraction")
        return next_question(answers, self._artifact)

    def _clarification(
        self, row: KidsSession, answers: dict[str, Any], step: KidsStep | None, snapshot: Snapshot
    ) -> KidsStep | None:
        # An additional observer may clarify breathing while that answer can
        # still change orientation. Respect a caregiver's choice to decline.
        if (
            step is None
            or step.stage in {"ENTRY", "L", "BISQ", "BEARS", "COMMON", "HABITS"}
            or "observer" not in answers
            or answers.get("pauses") is not None
            or snapshot.priority == "U2"
        ):
            return None
        observers = answers["observer"] or []
        if not (set(observers) - {answers.get("respondent"), "none"}):
            return None
        stored = self._latest(row)
        observation = stored.get("pauses")
        key = "clarify:pauses"
        if observation and observation.status in {"unknown", "not_observed"} and key not in stored:
            return KidsStep(key, "pauses", "ask", "CLARIFY")
        return None

    def _state(self, row: KidsSession, locale: str) -> KidsStateDTO:
        locale = locale if locale in {"es", "en", "ca", "fr"} else row.locale
        answers = self._clinical(row)
        snapshot = self._evaluate(row, answers)
        step = self._current(row, answers)
        done = step is None
        return KidsStateDTO(
            session_id=row.id,
            status=_status(row, snapshot, done),
            revision=row.revision,
            population="kids",
            instrument=_instrument(snapshot.instrument),
            stage=None if step is None else step.stage or _stage(self._artifact, step.question_id),
            step=None if step is None else self._step_dto(row, step, answers, snapshot, locale),
            result=None if not done else self._result(row, snapshot, answers, locale),
            urgent_help=ui_text("urgent", locale),
            notices=notices(
                self._artifact,
                snapshot,
                answers,
                locale,
                rechecking=bool((_pending(row) or {}).get("recheck")),
            )
            if self._artifact.stages and not done
            else [],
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
                for item in self._latest(row).values()
                if item.question_id
                not in ({"confirm"} if self._artifact.stages else {"age", "guardian", SUMMARY})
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
        options = (
            adaptive_options(question, locale, snapshot.closure)
            if question.ui
            else [
                KidsOptionDTO(id=option, label=option_label(question.id, option, locale))
                for option in question.options
            ]
        )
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
            allow_absence=question.ui is None and question.id not in {"age", "guardian"},
            extraction=None,
            ui=adaptive_ui(question, locale) if question.ui else None,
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
                    input=KidsExtractionInputDTO(
                        type=question.kind,
                        options=adaptive_options(question, locale, ()),
                        minimum=question.minimum,
                        maximum=question.maximum,
                        step=question.ui.step,
                    )
                    if question.ui and question.kind in {"bool", "enum", "int", "min", "number"}
                    else None,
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
            content_sha256=row.content_sha256,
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
                    text=closure_text(
                        rule.id, rule.text, locale, adaptive=bool(self._artifact.stages)
                    ),
                )
                for rule in snapshot.closure
            ],
            diary_status=(
                "declined"
                if self._artifact.stages
                and snapshot.diary == "pending"
                and self._latest(row)["diary"].status == "declined"
                else snapshot.diary
            ),
            confirmed=snapshot.confirmed,
            handoff="adult" if snapshot.handoff == "adult" else None,
            blocked=snapshot.blocked,
            clinical_status=(
                "approved" if self._artifact.production_enabled else "pending_pediatric_review"
            ),
            limits=ui_text("limits", locale),
            criterion_f="pending",
            etiology="undetermined",
            assessment=self._assessment(row, snapshot, answers) if self._artifact.stages else None,
        )

    def _assessment(
        self, row: KidsSession, snapshot: Snapshot, answers: dict[str, Any]
    ) -> KidsAssessmentDTO:
        ids = list(snapshot.closure_ids)
        follow_up = (
            (row.finished_at.replace(tzinfo=UTC) + timedelta(days=self._artifact.follow_up_days))
            .date()
            .isoformat()
            if row.finished_at
            and snapshot.confirmed
            and snapshot.priority == "U4"
            and snapshot.screen is False
            and any(rule.kind == "habit" for rule in snapshot.closure)
            else None
        )
        return KidsAssessmentDTO(
            criteria=dict(snapshot.criteria),
            pattern=snapshot.pattern,
            missing=list(snapshot.missing),
            reasons=[
                KidsReasonDTO(rule=reason.rule, question_id=reason.question_id)
                for reason in snapshot.reasons
            ],
            actions=KidsActionsDTO(
                matched_ids=ids,
                immediate_ids=[
                    rule.id
                    for rule in snapshot.closure
                    if rule.kind in self._artifact.immediate_kinds
                ],
                shown_ids=ids,
                selected_ids=[
                    key for key in (answers.get("goal") or []) if key in self._goal_ids(snapshot)
                ],
                pending_ids=[
                    rule.id
                    for rule in snapshot.closure
                    if rule.kind == "safety" and answers.get("can_prepare") is not True
                ],
                follow_up_at=follow_up,
            ),
        )

    @staticmethod
    def _goal_ids(snapshot: Snapshot) -> tuple[str, ...]:
        return tuple(rule.id for rule in snapshot.closure if rule.kind in {"route", "habit"})

    def _latest(self, row: KidsSession) -> dict[str, Any]:
        current: dict[str, Any] = {}
        for answer in self._repo.answers(row.id):
            current.pop(answer.question_id, None)
            if answer.status != "superseded":
                current[answer.question_id] = answer
        return current

    def _clinical(self, row: KidsSession) -> dict[str, Any]:
        answers: dict[str, Any] = {}
        for item in self._latest(row).values():
            if item.question_id not in self._artifact.questions and item.question_id != SUMMARY:
                continue
            if item.status != "known" or item.value_json is None:
                answers[item.question_id] = None
            else:
                answers[item.question_id] = json.loads(item.value_json)
        return answers

    def _evaluate(self, row: KidsSession, answers: dict[str, Any]) -> Snapshot:
        return evaluate(answers, self._artifact, self._context(row))

    def _context(self, row: KidsSession) -> dict[str, bool]:
        if not self._artifact.stages:
            return {}
        current = self._latest(row)
        ev = SessionEval(self._artifact, self._clinical(row))
        observed = (
            self._artifact.question(qid)
            for qid, answer in current.items()
            if qid in self._artifact.questions and answer.status in {"unknown", "not_observed"}
        )
        context = {
            "observation_gap": any(
                question.ui is not None
                and "not_observed" in question.ui.allowed_statuses
                and ev.applicability(question).is_true
                for question in observed
            )
        }
        for flag, qid in {
            "reported_self_roll": "roll",
            "reported_leg_symptom": "legs",
            "reported_weakness": "weak",
            "needs_context_review": "development",
        }.items():
            answer = current.get(qid)
            context[flag] = bool(
                answer
                and answer.source.startswith("ai_")
                and answer.value_json
                and json.loads(answer.value_json) in (True, "attempt", "one", "both")
            )
        return context

    def _owned(
        self, session_id: str, actor_id: str | None, *, lock: bool = False
    ) -> KidsSession | None:
        row = self._repo.get(session_id, lock=lock)
        if row is None or (row.owner_id is not None and row.owner_id != actor_id):
            return None
        candidates = [self._default_artifact, kids_artifact()]
        if row.content_version in V06_ARTIFACT_FILES:
            candidates.append(kids_v06_artifact(row.content_version))
        for artifact in candidates:
            if (artifact.version, artifact.sha256) == (row.content_version, row.content_sha256):
                self._artifact = artifact
                return row
        raise KidsRejected("unsupported_version")

    def _retry(self, row: KidsSession, body: KidsAnswerRequestDTO) -> bool:
        rows = self._repo.answers(row.id)
        if not self._artifact.stages:
            return bool(rows) and rows[-1].question_id == body.key
        qid = body.key.removeprefix("recheck:").removeprefix("clarify:")
        latest = next(
            (
                answer
                for answer in reversed(rows)
                if answer.source == "caregiver" and ":" not in answer.question_id
            ),
            None,
        )
        if not latest or latest.question_id != qid:
            return False
        if latest.status != "known":
            return latest.status == body.absence
        if body.value is None:
            return False
        detail = self._latest(row).get(f"detail:{qid}")
        return (
            latest.value_json == json.dumps(body.value, ensure_ascii=False)
            and (json.loads(detail.value_json) if detail else None) == body.detail
        )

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
    if snapshot.priority in _STOP:
        return "stopped"
    if snapshot.blocked:
        return "blocked"
    return "finished"


def _instrument(value: str | None) -> Any:
    if value in {"BISQ", "BEARS", "adult"}:
        return value
    return None


def _priority(value: str | None) -> Any:
    if value in {"U0", "U1", "U2", "U3", "U4"}:
        return value
    return None
