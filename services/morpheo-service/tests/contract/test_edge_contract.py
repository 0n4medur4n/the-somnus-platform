"""Contract test for the edge <-> morpheo boundary (build plan §20 Checkpoint 10.2).

Validates the Python provider DTOs (src/morpheo/schemas/assessment.py) and the
engine's real output against the SAME generated JSON Schema the TypeScript
consumer uses (schemas/json-schema/morpheo/, produced from the Zod source of
truth in packages/api-contracts). A drift on the Python side fails here; the Zod
side owns the reciprocal drift guard (packages/api-contracts/.../morpheo.test.ts).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import jsonschema
import pytest
from pydantic import BaseModel

from morpheo.clinical.loader import load_clinical
from morpheo.clinical.models import ModuleId, RoleId, SafetyLevelId
from morpheo.domain.engine import AssessmentInput, run_assessment
from morpheo.schemas.assessment import (
    AnswerSubmitRequestDTO,
    AssessmentClaimRequestDTO,
    AssessmentClaimResponseDTO,
    AssessmentCreateRequestDTO,
    AssessmentCreateResponseDTO,
    AssessmentResultDTO,
    AssessmentSnapshotResponseDTO,
    OwnAssessmentDTO,
    OwnAssessmentsResponseDTO,
    UserAssessmentSnapshotDTO,
    UserAssessmentsRequestDTO,
    UserAssessmentsResponseDTO,
)
from morpheo.schemas.content import build_content_response
from morpheo.schemas.maintenance import (
    AccountAssessmentsDeleteRequestDTO,
    MaintenanceDeleteRequestDTO,
    MaintenanceDeleteResultDTO,
)
from morpheo.schemas.sources import build_clinical_sources

SCHEMA_DIR = Path(__file__).resolve().parents[4] / "schemas" / "json-schema" / "morpheo"
BUNDLE = load_clinical()


def _schema(name: str) -> dict[str, Any]:
    return json.loads((SCHEMA_DIR / f"{name}.json").read_text(encoding="utf-8"))


def _dump(dto: BaseModel) -> dict[str, Any]:
    return dto.model_dump(by_alias=True, mode="json")


def test_all_schema_artifacts_are_present() -> None:
    expected = {
        "AssessmentCreateRequest",
        "AssessmentCreateResponse",
        "AnswerSubmitRequest",
        "AssessmentResult",
        "AssessmentClaimRequest",
        "AssessmentClaimResponse",
        "AssessmentSnapshotResponse",
        "ClinicalSourcesResponse",
        "MaintenanceDeleteRequest",
        "MaintenanceDeleteResult",
        "AccountAssessmentsDeleteRequest",
        "UserAssessmentsRequest",
        "UserAssessmentSnapshot",
        "UserAssessmentsResponse",
        "OwnAssessment",
        "OwnAssessmentsResponse",
        "FunnelState",
        "FunnelCreateRequest",
        "FunnelAnswerRequest",
        "FunnelRewindRequest",
        "FunnelConfigResponse",
        "FunnelOwnSessions",
        "FunnelCaseOpenRequest",
        "FunnelCase",
        "FunnelCaseStatsRequest",
        "FunnelCaseStats",
        "FunnelCaseBackfillResult",
        "KidsState",
        "KidsCreateRequest",
        "KidsAnswerRequest",
        "KidsRewindRequest",
    }
    present = {path.stem for path in SCHEMA_DIR.glob("*.json")}
    assert expected <= present


# --- provider DTOs conform to the shared schema ---


def test_create_request_dto_conforms() -> None:
    dto = AssessmentCreateRequestDTO(
        role=RoleId.PARENT,
        consent_given=True,
        age_years=8,
        guardianship_confirmed=True,
        base_orientation="L2",
    )
    jsonschema.validate(_dump(dto), _schema("AssessmentCreateRequest"))


def test_create_response_dto_conforms_for_allowed_and_blocked() -> None:
    allowed = AssessmentCreateResponseDTO(allowed=True, session_id="abc", reason=None)
    blocked = AssessmentCreateResponseDTO(allowed=False, session_id=None, reason="consent_required")
    jsonschema.validate(_dump(allowed), _schema("AssessmentCreateResponse"))
    jsonschema.validate(_dump(blocked), _schema("AssessmentCreateResponse"))


def test_answer_submit_dto_conforms_for_complaint_and_signal() -> None:
    complaint = AnswerSubmitRequestDTO(kind="complaint", name="ronquido")
    signal = AnswerSubmitRequestDTO(kind="signal", name="witnessed_apneas", value="unknown")
    jsonschema.validate(_dump(complaint), _schema("AnswerSubmitRequest"))
    jsonschema.validate(_dump(signal), _schema("AnswerSubmitRequest"))


def test_claim_dtos_conform() -> None:
    request = AssessmentClaimRequestDTO(token="t-1")
    won = AssessmentClaimResponseDTO(success=True, snapshot_id="snap-1", reason=None)
    lost = AssessmentClaimResponseDTO(
        success=False, snapshot_id=None, reason="already_claimed_or_expired"
    )
    jsonschema.validate(_dump(request), _schema("AssessmentClaimRequest"))
    jsonschema.validate(_dump(won), _schema("AssessmentClaimResponse"))
    jsonschema.validate(_dump(lost), _schema("AssessmentClaimResponse"))


def test_snapshot_response_dto_conforms() -> None:
    result = AssessmentResultDTO(
        role=RoleId.ADULT,
        level=SafetyLevelId.L1,
        stop=True,
        privacy_block=False,
        routes=[ModuleId.SLP],
        triggered_rules=["SAFE-003"],
        workflow_version="1.0",
        content_version="1.0",
    )
    snapshot = AssessmentSnapshotResponseDTO(
        snapshot_id="snap-1",
        session_id="sess-1",
        result=result,
        workflow_version="1.0",
        content_version="1.0",
    )
    jsonschema.validate(_dump(snapshot), _schema("AssessmentSnapshotResponse"))


def test_user_assessments_dtos_conform() -> None:
    """Break-glass boundary (Addendum A §A2.3 / Checkpoint 15.5)."""
    jsonschema.validate(
        _dump(UserAssessmentsRequestDTO(user_id="user-1")),
        _schema("UserAssessmentsRequest"),
    )

    snapshot = UserAssessmentSnapshotDTO(
        snapshot_id="snap-1",
        session_id="sess-1",
        result=AssessmentResultDTO(
            role=RoleId.ADULT,
            level=SafetyLevelId.L4,
            stop=False,
            privacy_block=False,
            routes=[ModuleId.INS],
            triggered_rules=[],
            workflow_version="1.0",
            content_version="1.0",
        ),
        workflow_version="1.0",
        content_version="1.0",
        created_at=datetime(2026, 9, 4, 9, 0, tzinfo=UTC).isoformat(),
    )
    jsonschema.validate(_dump(snapshot), _schema("UserAssessmentSnapshot"))
    jsonschema.validate(
        _dump(UserAssessmentsResponseDTO(snapshots=[snapshot])),
        _schema("UserAssessmentsResponse"),
    )


def test_own_assessments_dtos_conform() -> None:
    item = OwnAssessmentDTO(
        session_id="sess-1",
        role=RoleId.PARENT,
        level=SafetyLevelId.L3,
        stop=False,
        created_at=datetime(2026, 10, 5, 9, 30, tzinfo=UTC).isoformat(),
    )
    jsonschema.validate(_dump(item), _schema("OwnAssessment"))
    jsonschema.validate(
        _dump(OwnAssessmentsResponseDTO(assessments=[item])), _schema("OwnAssessmentsResponse")
    )


def test_own_assessment_without_a_timezone_is_rejected_by_the_shared_schema() -> None:
    item = OwnAssessmentDTO(
        session_id="sess-1",
        role=RoleId.ADULT,
        level=None,
        stop=True,
        created_at=datetime(2026, 10, 5, 9, 30).isoformat(),
    )
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(_dump(item), _schema("OwnAssessment"))


def test_content_response_from_artifacts_conforms() -> None:
    payload = _dump(build_content_response(BUNDLE))
    jsonschema.validate(payload, _schema("AssessmentContentResponse"))
    assert payload["locale"] == "es"
    assert len(payload["modules"]) == 6
    # The content endpoint reports the bumped content_version, not the rule version.
    assert payload["workflowVersion"] == "1.0"
    assert payload["contentVersion"] == "1.4"
    assert len(payload["safetyPrompts"]) == 22
    # Every BLOQUEAR claim statement is exposed for a consumer's scanner (§15).
    assert len(payload["blockedClaims"]) == 6
    assert any("sustituye una consulta" in claim for claim in payload["blockedClaims"])
    # The governed limits statements are the CLM-006/007/008 replacement text,
    # verbatim and in order (build plan §14b / §15).
    assert payload["limitsText"] == [
        "Morpheo organiza los síntomas y propone qué conviene valorar con un profesional.",
        (
            "Un resultado orientativo bajo no descarta un trastorno; "
            "consulta si los síntomas persisten o preocupan."
        ),
        "Información general y preguntas para comentar con tu profesional.",
    ]


def test_maintenance_dtos_conform() -> None:
    request = MaintenanceDeleteRequestDTO(before=datetime(2026, 8, 20, 12, 0, tzinfo=UTC))
    jsonschema.validate(_dump(request), _schema("MaintenanceDeleteRequest"))
    result = MaintenanceDeleteResultDTO(deleted=3)
    jsonschema.validate(_dump(result), _schema("MaintenanceDeleteResult"))
    account = AccountAssessmentsDeleteRequestDTO(user_id="user-1")
    jsonschema.validate(_dump(account), _schema("AccountAssessmentsDeleteRequest"))


def test_clinical_sources_from_artifacts_conforms() -> None:
    payload = _dump(build_clinical_sources(BUNDLE))
    jsonschema.validate(payload, _schema("ClinicalSourcesResponse"))
    # The fifteen approved clinical sources (SRC-01…SRC-15), for report grounding.
    assert len(payload["sources"]) == 15
    ids = {source["id"] for source in payload["sources"]}
    assert ids == {f"SRC-{n:02d}" for n in range(1, 16)}
    assert payload["contentVersion"] == "1.4"
    assert all(source["citation"] and source["use"] for source in payload["sources"])

    # `citedByRules` is the field the report resolves a citation BY (Checkpoint
    # 11.3 Stage 4), so it is reconciled against the artifact rather than merely
    # asserted present: every rule->source edge in `safety_rules[].sources` has
    # to appear, and no edge may be invented.
    expected: dict[str, set[str]] = {source.id: set() for source in BUNDLE.workflows.sources}
    for rule in BUNDLE.workflows.safety_rules:
        for source_id in rule.sources:
            expected[source_id].add(rule.id)
    actual = {source["id"]: set(source["citedByRules"]) for source in payload["sources"]}
    assert actual == expected
    # Sorted, so one artifact always yields one response and a report grounded
    # twice cites in the same order both times.
    assert all(
        source["citedByRules"] == sorted(source["citedByRules"]) for source in payload["sources"]
    )


# --- the engine's real output maps to a conforming result DTO ---


def test_engine_result_maps_and_conforms() -> None:
    # T-03: driving near-miss -> SLP, L1, stop.
    result = run_assessment(
        AssessmentInput(
            role=RoleId.ADULT,
            age_years=35,
            complaints=frozenset({"somnolencia al volante"}),
            safety_answers={"sleepiness_near_miss": True},
        ),
        BUNDLE,
    )
    payload = _dump(AssessmentResultDTO.from_result(result))
    jsonschema.validate(payload, _schema("AssessmentResult"))
    assert set(payload) == {
        "role",
        "level",
        "stop",
        "privacyBlock",
        "routes",
        "triggeredRules",
        "workflowVersion",
        "contentVersion",
    }
    assert payload["level"] == "L1"
    assert payload["stop"] is True
    assert payload["routes"] == ["SLP"]


def test_privacy_blocked_result_maps_and_conforms() -> None:
    # T-12: professional with identifiable data -> privacy block, no level/routes.
    result = run_assessment(
        AssessmentInput(
            role=RoleId.PROFESSIONAL,
            professional_confirmed=True,
            contains_identifiable_data=True,
        ),
        BUNDLE,
    )
    payload = _dump(AssessmentResultDTO.from_result(result))
    jsonschema.validate(payload, _schema("AssessmentResult"))
    assert payload["level"] is None
    assert payload["privacyBlock"] is True
    assert payload["routes"] == []


# --- the shared schema is genuinely strict (negative) ---


def _valid_result_payload() -> dict[str, Any]:
    return {
        "role": "adult",
        "level": "L1",
        "stop": True,
        "privacyBlock": False,
        "routes": ["SLP"],
        "triggeredRules": ["SAFE-003"],
        "workflowVersion": "1.0",
        "contentVersion": "1.0",
    }


def test_schema_rejects_unknown_field() -> None:
    payload = _valid_result_payload() | {"diagnosis": "insomnia"}
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(payload, _schema("AssessmentResult"))


def test_schema_rejects_unknown_enum_member() -> None:
    payload = _valid_result_payload() | {"role": "clinician"}
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(payload, _schema("AssessmentResult"))


def test_schema_requires_level_present_even_if_null() -> None:
    payload = _valid_result_payload()
    del payload["level"]
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(payload, _schema("AssessmentResult"))


# --- enum parity: the contract vocabulary equals morpheo's clinical enums ---


def test_role_enum_parity() -> None:
    schema = _schema("AssessmentResult")
    assert schema["properties"]["role"]["enum"] == [role.value for role in RoleId]


def test_module_enum_parity() -> None:
    schema = _schema("AssessmentResult")
    assert schema["properties"]["routes"]["items"]["enum"] == [module.value for module in ModuleId]


def test_level_enum_parity() -> None:
    schema = _schema("AssessmentResult")
    branches = schema["properties"]["level"]["anyOf"]
    enum_branch = next(branch for branch in branches if "enum" in branch)
    assert enum_branch["enum"] == [level.value for level in SafetyLevelId]


# --- the v2 interview (embudo v0.2) ---


def test_every_v2_state_of_an_interview_conforms() -> None:
    """Plays two vignettes through the real routes (SQLite) and validates every
    state the provider returns, and every request it accepted, against the
    schemas generated from the Zod contract."""
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from morpheo.funnel.artifact import funnel_artifact
    from morpheo.funnel.interview import Answer, next_step
    from morpheo.funnel.vignettes import answer_request, load_vignettes, scripted_answer
    from morpheo.infrastructure.models import (
        Base,
        FunnelAnswer,
        FunnelCase,
        FunnelCaseAccess,
        FunnelCaseChange,
        FunnelCaseRecord,
        FunnelSession,
    )
    from morpheo.main import create_app
    from morpheo.schemas.funnel import FunnelConfigResponseDTO
    from morpheo.settings.config import Settings

    app = create_app(Settings(_env_file=None))
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(
        engine,
        tables=[
            m.__table__
            for m in (
                FunnelSession,
                FunnelAnswer,
                FunnelCase,
                FunnelCaseRecord,
                FunnelCaseChange,
                FunnelCaseAccess,
            )
        ],
    )
    app.state.session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    artifact = funnel_artifact()
    state_schema, answer_schema = _schema("FunnelState"), _schema("FunnelAnswerRequest")
    jsonschema.validate({"consentGiven": True}, _schema("FunnelCreateRequest"))
    jsonschema.validate({"key": "Q05"}, _schema("FunnelRewindRequest"))
    jsonschema.validate(
        _dump(FunnelConfigResponseDTO(active_flow="v2")), _schema("FunnelConfigResponse")
    )
    with TestClient(app) as client:
        for vignette in [v for v in load_vignettes() if v["id"] in ("FT-4", "V-12")]:
            state = client.post("/internal/v1/funnel/sessions", json={"consentGiven": True})
            body = state.json()
            answers: dict[str, Answer] = {}
            while body["step"] is not None:
                jsonschema.validate(body, state_schema)
                step = next_step(artifact, answers, app.state.instruments)
                assert step is not None
                answer, _ = scripted_answer(vignette, step)
                request = answer_request(step.key, answer, step.definition)
                jsonschema.validate(request, answer_schema)
                body = client.post(
                    f"/internal/v1/funnel/sessions/{body['sessionId']}/answers", json=request
                ).json()
                answers[step.key] = answer
            jsonschema.validate(body, state_schema)
            assert body["result"]["texts"]

            # Its case (ADR 0024), opened as the console does, validates too.
            open_request = {
                "caseCode": body["caseCode"],
                "category": "legal",
                "justification": "Reclamación formal recibida, expediente 12.",
            }
            jsonschema.validate(open_request, _schema("FunnelCaseOpenRequest"))
            case = client.post(
                "/internal/v1/funnel/cases/open",
                json=open_request,
                headers={"X-Somnus-Actor-Id": "admin-1"},
            )
            assert case.status_code == 200, case.text
            jsonschema.validate(case.json(), _schema("FunnelCase"))

        jsonschema.validate({}, _schema("FunnelCaseStatsRequest"))
        stats = client.post("/internal/v1/funnel/cases/stats", json={})
        jsonschema.validate(stats.json(), _schema("FunnelCaseStats"))
        backfill = client.post("/internal/v1/maintenance/funnel-cases/backfill")
        jsonschema.validate(backfill.json(), _schema("FunnelCaseBackfillResult"))


def test_the_own_sessions_list_conforms() -> None:
    from morpheo.schemas.funnel import FunnelOwnSessionDTO, FunnelOwnSessionsDTO

    listed = FunnelOwnSessionsDTO(
        sessions=[
            FunnelOwnSessionDTO(
                session_id="f-1",
                status="finished",
                main_action="TERAPIA",
                headline=["Le proponemos una terapia específica para el insomnio, llamada TCC-I."],
                created_at="2026-10-28T10:00:00+00:00",
            ),
            FunnelOwnSessionDTO(
                session_id="f-2",
                status="stopped",
                main_action=None,
                headline=[],
                created_at="2026-10-28T11:00:00+00:00",
            ),
        ]
    )
    jsonschema.validate(_dump(listed), _schema("FunnelOwnSessions"))


def test_kids_contract_matches_the_guardian_interview() -> None:
    from morpheo.schemas.kids import (
        KidsAnswerRequestDTO,
        KidsCreateRequestDTO,
        KidsResultDTO,
        KidsStateDTO,
        KidsStepDTO,
    )

    created = KidsCreateRequestDTO(
        consent_given=True, age_months=40, guardian_confirmed=True, locale="es"
    )
    jsonschema.validate(_dump(created), _schema("KidsCreateRequest"))
    answered = KidsAnswerRequestDTO(key="danger", revision=2, value=False)
    jsonschema.validate(_dump(answered), _schema("KidsAnswerRequest"))
    state = KidsStateDTO(
        session_id="k-1",
        status="stopped",
        revision=3,
        population="kids",
        instrument="BEARS",
        stage=None,
        step=None,
        urgent_help="Si hay peligro ahora, llama al 112.",
        result=KidsResultDTO(
            version="0.4.0-draft",
            content_sha256="abc",
            instrument="BEARS",
            priority="U0",
            completeness="UX",
            screen=None,
            routes=[],
            messages=["Busca asistencia de emergencia ahora. En España llama al 112."],
            narrative=None,
            closure=[],
            diary_status="not_offered",
            confirmed=False,
            handoff=None,
            blocked=None,
            clinical_status="pending_pediatric_review",
            limits="Esto orienta.",
            criterion_f="pending",
            etiology="undetermined",
        ),
    )
    jsonschema.validate(_dump(state), _schema("KidsState"))
    asking = state.model_copy(
        update={
            "status": "open",
            "result": None,
            "stage": "F0",
            "step": KidsStepDTO(
                key="danger",
                question_id="danger",
                kind="ask",
                type="bool",
                text="¿Peligro?",
                options=[],
                minimum=None,
                maximum=None,
                unit=None,
                allow_absence=True,
                extraction=None,
            ),
        }
    )
    jsonschema.validate(_dump(asking), _schema("KidsState"))
