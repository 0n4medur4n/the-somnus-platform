"""Persistence for the Kids interview. Health answers are stored, never logged."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any, cast

from sqlalchemy import CursorResult, delete, select
from sqlalchemy.orm import Session

from morpheo.infrastructure.models import KidsAnswer, KidsSession, MorpheoAuditEvent

_SYNC = {"synchronize_session": False}


class KidsRepository:
    def __init__(self, session: Session) -> None:
        self._s = session

    def create(
        self,
        owner_id: str | None,
        *,
        content_version: str,
        content_sha256: str,
        locale: str,
    ) -> KidsSession:
        row = KidsSession(
            id=str(uuid.uuid4()),
            owner_id=owner_id,
            consent_given=True,
            status="open",
            content_version=content_version,
            content_sha256=content_sha256,
            revision=0,
            locale=locale,
            narrative=None,
            narrative_done=False,
            pending_json=None,
        )
        self._s.add(row)
        self._s.flush()
        return row

    def get(self, session_id: str, *, lock: bool = False) -> KidsSession | None:
        return self._s.get(KidsSession, session_id, with_for_update=lock)

    def commit(self) -> None:
        self._s.commit()

    def answers(self, session_id: str) -> list[KidsAnswer]:
        stmt = select(KidsAnswer).where(KidsAnswer.session_id == session_id).order_by(KidsAnswer.id)
        return list(self._s.scalars(stmt))

    def add_answer(
        self,
        session: KidsSession,
        question_id: str,
        status: str,
        value: Any,
        source: str,
        *,
        advance: bool = True,
        reopen: bool = True,
    ) -> None:
        self._s.add(
            KidsAnswer(
                session_id=session.id,
                question_id=question_id,
                status=status,
                value_json=None if value is None else json.dumps(value, ensure_ascii=False),
                source=source,
            )
        )
        if advance:
            session.revision += 1
        if reopen:
            self._touch(session)
        self._s.flush()

    def set_pending(self, session: KidsSession, pending: dict[str, Any] | None) -> None:
        session.pending_json = None if pending is None else json.dumps(pending, ensure_ascii=False)
        self._s.flush()

    def set_narrative(self, session: KidsSession, text: str | None) -> None:
        session.narrative = text or None
        session.narrative_done = True
        self._s.flush()

    def set_status(self, session: KidsSession, status: str) -> None:
        session.status = status
        session.finished_at = None if status == "open" else datetime.now(UTC).replace(tzinfo=None)
        self._s.flush()

    def delete_one(self, session: KidsSession, answer_id: int) -> None:
        """Remove a single answer so a safety question can be asked again."""
        self._s.execute(
            delete(KidsAnswer).where(
                KidsAnswer.session_id == session.id, KidsAnswer.id == answer_id
            ),
            execution_options=_SYNC,
        )
        session.revision += 1
        self._s.flush()

    def delete_from(self, session: KidsSession, first_answer_id: int) -> None:
        self._s.execute(
            delete(KidsAnswer).where(
                KidsAnswer.session_id == session.id, KidsAnswer.id >= first_answer_id
            ),
            execution_options=_SYNC,
        )
        session.revision += 1
        session.pending_json = None
        session.status = "open"
        session.finished_at = None
        session.narrative = None
        session.narrative_done = False
        self._s.flush()

    def audit(self, session_id: str, event_type: str, payload: dict[str, Any]) -> None:
        """A privacy-safe record: ids and versions, never an answer or a free text."""
        self._s.add(
            MorpheoAuditEvent(
                session_id=session_id,
                event_type=event_type,
                payload_json=json.dumps(payload, ensure_ascii=False),
            )
        )
        self._s.flush()

    def delete_anonymous_before(self, cutoff: datetime) -> int:
        ids = list(
            self._s.scalars(
                select(KidsSession.id).where(
                    KidsSession.owner_id.is_(None), KidsSession.created_at < cutoff
                )
            )
        )
        return self._delete_sessions(ids)

    def delete_owned_by(self, owner_id: str) -> int:
        ids = list(self._s.scalars(select(KidsSession.id).where(KidsSession.owner_id == owner_id)))
        return self._delete_sessions(ids)

    def _delete_sessions(self, ids: list[str]) -> int:
        if not ids:
            return 0
        self._s.execute(
            delete(KidsAnswer).where(KidsAnswer.session_id.in_(ids)), execution_options=_SYNC
        )
        result = cast(
            "CursorResult[Any]",
            self._s.execute(
                delete(KidsSession).where(KidsSession.id.in_(ids)), execution_options=_SYNC
            ),
        )
        self._s.commit()
        return result.rowcount

    @staticmethod
    def _touch(session: KidsSession) -> None:
        if session.status != "open":
            session.status = "open"
            session.finished_at = None
            session.narrative = None
            session.narrative_done = False
