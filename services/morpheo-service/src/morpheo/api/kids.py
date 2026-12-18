"""Kids interview HTTP API. Private: the edge is the only caller.

No clinical decision lives here. A signed-in guardian's id arrives only as the
actor header. Age under 18 months-cut stays in this engine; 216 months and
above is refused so the adult interview can start instead.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse

from morpheo.api.dependencies import SessionDep
from morpheo.application.kids_service import KidsRejected, KidsService
from morpheo.infrastructure.correlation import CORRELATION_ID_HEADER
from morpheo.infrastructure.errors import build_error_body
from morpheo.schemas.kids import (
    KidsAnswerRequestDTO,
    KidsCreateRequestDTO,
    KidsDiaryEntryDTO,
    KidsDiaryStateDTO,
    KidsRewindRequestDTO,
    KidsStateDTO,
)
from morpheo.settings.config import Settings

router = APIRouter(prefix="/internal/v1/kids", tags=["kids"])

OptionalActorId = Annotated[str | None, Header(alias="X-Somnus-Actor-Id")]
Locale = Annotated[Literal["es", "en", "ca", "fr"], Query()]

_NOT_FOUND = HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="interview not found")
_STATUS = {
    "revision_conflict": 409,
    "kids_disabled": 404,
    "adult_handoff": 409,
    "unsupported_version": 409,
    "diary_unavailable": 409,
}


def get_kids_service(session: SessionDep, request: Request) -> KidsService:
    settings: Settings = request.app.state.settings
    extractor = request.app.state.ai
    provider = None if extractor is None else extractor.provider
    return KidsService(
        session,
        enabled=settings.kids_funnel_enabled,
        v06_enabled=settings.use_kids_v06,
        provider=provider,
        synthetic=(settings.env in ("development", "test") and not settings.patient_data_allowed),
    )


KidsServiceDep = Annotated[KidsService, Depends(get_kids_service)]


def _found(state: KidsStateDTO | None) -> KidsStateDTO:
    if state is None:
        raise _NOT_FOUND
    return state


async def _kids_rejected(request: Request, exc: Exception) -> JSONResponse:
    code = exc.code if isinstance(exc, KidsRejected) else "invalid_value"
    correlation_id = getattr(request.state, "correlation_id", "unknown")
    body = build_error_body(
        code="VALIDATION_FAILED",
        message="The Kids interview could not accept that.",
        correlation_id=correlation_id,
        details={"reason": code},
    )
    return JSONResponse(
        status_code=_STATUS.get(code, 422),
        content=body,
        headers={CORRELATION_ID_HEADER: correlation_id},
    )


def register_kids_errors(app: FastAPI) -> None:
    app.add_exception_handler(KidsRejected, _kids_rejected)


@router.post("/sessions", response_model=KidsStateDTO, summary="Start a Kids interview.")
def create_session(
    body: KidsCreateRequestDTO, service: KidsServiceDep, actor_id: OptionalActorId = None
) -> KidsStateDTO:
    return service.create(owner_id=actor_id, body=body)


@router.get("/sessions/{session_id}", response_model=KidsStateDTO, summary="The Kids interview.")
def get_session(
    session_id: str,
    service: KidsServiceDep,
    actor_id: OptionalActorId = None,
    locale: Locale = "es",
) -> KidsStateDTO:
    return _found(service.state(session_id, actor_id, locale))


@router.post(
    "/sessions/{session_id}/answers",
    response_model=KidsStateDTO,
    summary="Answer the Kids step being served.",
)
def answer(
    session_id: str,
    body: KidsAnswerRequestDTO,
    service: KidsServiceDep,
    actor_id: OptionalActorId = None,
    locale: Locale = "es",
) -> KidsStateDTO:
    return _found(service.answer(session_id, actor_id, body, locale))


@router.post(
    "/sessions/{session_id}/back",
    response_model=KidsStateDTO,
    summary="Drop the last Kids answer.",
)
def back(
    session_id: str,
    service: KidsServiceDep,
    actor_id: OptionalActorId = None,
    locale: Locale = "es",
) -> KidsStateDTO:
    return _found(service.back(session_id, actor_id, locale))


@router.post(
    "/sessions/{session_id}/rewind",
    response_model=KidsStateDTO,
    summary="Change one Kids answer; later answers are dropped.",
)
def rewind(
    session_id: str,
    body: KidsRewindRequestDTO,
    service: KidsServiceDep,
    actor_id: OptionalActorId = None,
    locale: Locale = "es",
) -> KidsStateDTO:
    return _found(service.rewind(session_id, actor_id, body, locale))


@router.get(
    "/sessions/{session_id}/diary", response_model=KidsDiaryStateDTO, summary="Read the Kids diary."
)
def get_diary(
    session_id: str, service: KidsServiceDep, actor_id: OptionalActorId = None
) -> KidsDiaryStateDTO:
    state = service.diary(session_id, actor_id)
    if state is None:
        raise _NOT_FOUND
    return state


@router.post(
    "/sessions/{session_id}/diary",
    response_model=KidsDiaryStateDTO,
    summary="Record one local day.",
)
def record_diary(
    session_id: str,
    body: KidsDiaryEntryDTO,
    service: KidsServiceDep,
    actor_id: OptionalActorId = None,
) -> KidsDiaryStateDTO:
    state = service.record_diary(session_id, actor_id, body)
    if state is None:
        raise _NOT_FOUND
    return state
