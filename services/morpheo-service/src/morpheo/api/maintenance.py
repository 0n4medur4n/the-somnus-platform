"""Retention/cleanup endpoints (build plan §20 Checkpoint 12.2).

Private, server-to-server: the worker's Cloud Scheduler jobs call these to purge
rows older than a worker-computed cutoff. Morpheo owns the deletion (it owns the
data, §7); the worker owns the schedule. No assessment content leaves here.
"""

from __future__ import annotations

from fastapi import APIRouter

from morpheo.api.dependencies import SessionDep
from morpheo.api.funnel import FunnelServiceDep
from morpheo.repositories.assessment import AssessmentRepository
from morpheo.repositories.cases import CaseRepository
from morpheo.repositories.funnel import FunnelRepository
from morpheo.repositories.kids import KidsRepository
from morpheo.schemas.cases import FunnelCaseBackfillResultDTO
from morpheo.schemas.maintenance import (
    AccountAssessmentsDeleteRequestDTO,
    MaintenanceDeleteRequestDTO,
    MaintenanceDeleteResultDTO,
)

router = APIRouter(prefix="/internal/v1/maintenance", tags=["maintenance"])


@router.post(
    "/unclaimed-assessments/delete",
    response_model=MaintenanceDeleteResultDTO,
    summary="Delete open (unclaimed) assessments created before the cutoff (30-day TTL).",
)
def delete_unclaimed(
    body: MaintenanceDeleteRequestDTO, session: SessionDep
) -> MaintenanceDeleteResultDTO:
    deleted = AssessmentRepository(session).delete_unclaimed_before(body.before)
    # The v2 interviews of nobody in particular share the 30-day TTL.
    deleted += FunnelRepository(session).delete_anonymous_before(body.before)
    deleted += KidsRepository(session).delete_anonymous_before(body.before)
    return MaintenanceDeleteResultDTO(deleted=deleted)


@router.post(
    "/claim-tokens/delete",
    response_model=MaintenanceDeleteResultDTO,
    summary="Delete claim tokens created before the cutoff (72 h TTL).",
)
def delete_claim_tokens(
    body: MaintenanceDeleteRequestDTO, session: SessionDep
) -> MaintenanceDeleteResultDTO:
    deleted = AssessmentRepository(session).delete_claim_tokens_before(body.before)
    return MaintenanceDeleteResultDTO(deleted=deleted)


@router.post(
    "/user-assessments/delete",
    response_model=MaintenanceDeleteResultDTO,
    summary="Erase every assessment a user claimed (account deletion, §13.2).",
)
def delete_user_assessments(
    body: AccountAssessmentsDeleteRequestDTO, session: SessionDep
) -> MaintenanceDeleteResultDTO:
    deleted = AssessmentRepository(session).delete_by_claimed_by(body.user_id)
    # And every v2 interview that was theirs, with its answers.
    deleted += FunnelRepository(session).delete_owned_by(body.user_id)
    deleted += KidsRepository(session).delete_owned_by(body.user_id)
    return MaintenanceDeleteResultDTO(deleted=deleted)


@router.post(
    "/funnel-cases/delete",
    response_model=MaintenanceDeleteResultDTO,
    summary="Delete case records started before the cutoff (the legal retention period, ADR 0024).",
)
def delete_funnel_cases(
    body: MaintenanceDeleteRequestDTO, session: SessionDep
) -> MaintenanceDeleteResultDTO:
    # The period is the owner's legal decision; whoever calls computes the cutoff.
    return MaintenanceDeleteResultDTO(
        deleted=CaseRepository(session).delete_started_before(body.before)
    )


@router.post(
    "/funnel-cases/backfill",
    response_model=FunnelCaseBackfillResultDTO,
    summary="Open a case for every interview older than case records (run once, ADR 0024).",
)
def backfill_funnel_cases(service: FunnelServiceDep) -> FunnelCaseBackfillResultDTO:
    opened, unrebuilt = service.backfill_cases()
    return FunnelCaseBackfillResultDTO(opened=opened, unrebuilt=unrebuilt)
