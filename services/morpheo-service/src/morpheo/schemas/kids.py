"""Kids interview DTOs: the Python side of packages/api-contracts morpheo/kids.ts."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, model_validator

from morpheo.kids.artifact import Component
from morpheo.schemas.base import ContractModel
from morpheo.schemas.funnel import FunnelSex

KidsLocale = Literal["es", "en", "ca", "fr"]
KidsAbsence = Literal["unknown", "not_observed", "declined"]
KidsDecisionName = Literal["confirmado", "corregido", "quitado"]
# Who answers for the child, asked once at the start together with the guardian
# confirmation: every option is an adult authorised to answer.
KidsRespondent = Literal["mother", "father", "guardian", "other"]


class KidsOptionDTO(ContractModel):
    id: str
    label: str
    exclusive: bool = False


class KidsAbsenceOptionDTO(ContractModel):
    id: KidsAbsence
    label: str


class KidsFieldDTO(ContractModel):
    id: str
    label: str
    component: Literal["time", "textarea", "quantity_unit"]
    required: bool
    absences: list[KidsAbsenceOptionDTO]
    max_length: int | None
    minimum: int | None
    units: list[KidsOptionDTO]


class KidsUiDTO(ContractModel):
    component: Component
    absences: list[KidsAbsenceOptionDTO]
    max_length: int | None
    max_selected: int | None
    other_detail_max_length: int | None
    step: float | None
    fields: list[KidsFieldDTO]


class KidsExtractionInputDTO(ContractModel):
    type: Literal["bool", "enum", "int", "min", "number"]
    options: list[KidsOptionDTO]
    minimum: int | None
    maximum: int | None
    step: float | None


class KidsExtractionItemDTO(ContractModel):
    id: str
    question: str
    answer: str
    evidence: str
    input: KidsExtractionInputDTO | None = None


class KidsExtractionDTO(ContractModel):
    source: str
    items: list[KidsExtractionItemDTO]


class KidsStepDTO(ContractModel):
    key: str
    question_id: str
    kind: Literal["ask", "info", "confirm_extraction", "revise"]
    type: Literal[
        "bool", "int", "number", "min", "clock", "text", "enum", "multi_select", "object", "info"
    ]
    text: str
    options: list[KidsOptionDTO]
    minimum: int | None
    maximum: int | None
    unit: str | None
    allow_absence: bool
    extraction: KidsExtractionDTO | None
    ui: KidsUiDTO | None = None


class KidsClosureDTO(ContractModel):
    id: str
    kind: str
    text: str


class KidsReasonDTO(ContractModel):
    rule: str
    question_id: str


class KidsActionsDTO(ContractModel):
    matched_ids: list[str]
    immediate_ids: list[str]
    shown_ids: list[str]
    selected_ids: list[str]
    pending_ids: list[str]
    follow_up_at: str | None


class KidsAssessmentDTO(ContractModel):
    criteria: dict[str, bool | Literal["NA"] | None]
    pattern: bool | Literal["NA"] | None
    missing: list[str]
    reasons: list[KidsReasonDTO]
    actions: KidsActionsDTO


class KidsResultDTO(ContractModel):
    version: str
    content_sha256: str
    instrument: Literal["BISQ", "BEARS", "adult"] | None
    priority: Literal["U0", "U1", "U2", "U3", "U4"] | None
    completeness: Literal["complete", "UX"]
    screen: bool | None
    routes: list[str]
    messages: list[str]
    narrative: str | None
    closure: list[KidsClosureDTO]
    diary_status: str
    confirmed: bool
    handoff: Literal["adult"] | None
    blocked: str | None
    clinical_status: Literal["pending_pediatric_review", "approved"]
    limits: str
    criterion_f: Literal["pending"]
    etiology: Literal["undetermined"]
    assessment: KidsAssessmentDTO | None = None


class KidsStateDTO(ContractModel):
    session_id: str
    status: Literal["open", "finished", "stopped", "blocked"]
    revision: int
    population: Literal["kids"]
    instrument: Literal["BISQ", "BEARS", "adult"] | None
    stage: str | None
    step: KidsStepDTO | None
    result: KidsResultDTO | None
    urgent_help: str
    notices: list[str] = Field(default_factory=list)


class KidsCreateRequestDTO(ContractModel):
    consent_given: bool
    age_months: int = Field(ge=0, le=1800)
    child_sex: FunnelSex | Literal["unknown", "declined"] | None = None
    respondent: KidsRespondent | None = None
    guardian_confirmed: bool
    locale: KidsLocale = "es"


class KidsDecisionDTO(ContractModel):
    id: str = Field(min_length=1, max_length=64)
    decision: KidsDecisionName
    value: Any | None = None


class KidsAnswerRequestDTO(ContractModel):
    key: str = Field(min_length=1, max_length=64)
    revision: int = Field(ge=0)
    value: Any | None = None
    absence: KidsAbsence | None = None
    decisions: list[KidsDecisionDTO] | None = None
    detail: str | None = Field(default=None, min_length=1, max_length=300)

    @model_validator(mode="after")
    def exactly_one_payload(self) -> KidsAnswerRequestDTO:
        present = [self.value is not None, self.absence is not None, self.decisions is not None]
        if sum(present) != 1:
            raise ValueError("exactly one of value, absence and decisions")
        return self


class KidsRewindRequestDTO(ContractModel):
    key: str = Field(min_length=1, max_length=64)
    revision: int = Field(ge=0)


class KidsDiaryIntervalDTO(ContractModel):
    start: str = Field(max_length=42)
    end: str = Field(max_length=42)


class KidsDiaryEntryDTO(ContractModel):
    local_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    timezone: str = Field(min_length=1, max_length=64)
    observer: Literal["mother", "father", "guardian", "other"]
    day_type: Literal["school", "free", "atypical"]
    bed: str | None = Field(max_length=42)
    attempt: str | None = Field(max_length=42)
    onset: str | None = Field(max_length=42)
    final_wake: str | None = Field(max_length=42)
    rise: str | None = Field(max_length=42)
    wake_intervals: list[KidsDiaryIntervalDTO] | None = Field(max_length=20)
    nap_intervals: list[KidsDiaryIntervalDTO] | None = Field(max_length=20)
    notes: dict[
        Literal[
            "feeds", "help", "breathing", "events", "illness", "medication", "mood", "sleepiness"
        ],
        str,
    ]


class KidsDiaryMetricDTO(ContractModel):
    observed_days: int
    recorded_days: int
    mean_minutes: float | None
    median_minutes: float | None
    minimum_minutes: float | None
    maximum_minutes: float | None
    school_mean_minutes: float | None
    free_mean_minutes: float | None


class KidsDiaryReviewDTO(ContractModel):
    status: Literal["incomplete", "provisional", "complete"]
    valid_days: int
    target_days: int
    night: KidsDiaryMetricDTO
    naps: KidsDiaryMetricDTO
    total: KidsDiaryMetricDTO


class KidsDiaryStateDTO(ContractModel):
    entries: list[KidsDiaryEntryDTO]
    review: KidsDiaryReviewDTO
