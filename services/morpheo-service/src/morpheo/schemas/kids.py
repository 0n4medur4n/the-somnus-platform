"""Kids interview DTOs: the Python side of packages/api-contracts morpheo/kids.ts."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, model_validator

from morpheo.schemas.base import ContractModel

KidsLocale = Literal["es", "en", "ca", "fr"]
KidsAbsence = Literal["unknown", "not_observed", "declined"]
KidsDecisionName = Literal["confirmado", "corregido", "quitado"]


class KidsOptionDTO(ContractModel):
    id: str
    label: str


class KidsExtractionItemDTO(ContractModel):
    id: str
    question: str
    answer: str
    evidence: str


class KidsExtractionDTO(ContractModel):
    source: str
    items: list[KidsExtractionItemDTO]


class KidsStepDTO(ContractModel):
    key: str
    question_id: str
    kind: Literal["ask", "info", "confirm_extraction", "revise"]
    type: Literal["bool", "int", "number", "min", "clock", "text", "enum", "info"]
    text: str
    options: list[KidsOptionDTO]
    minimum: int | None
    maximum: int | None
    unit: str | None
    allow_absence: bool
    extraction: KidsExtractionDTO | None


class KidsClosureDTO(ContractModel):
    id: str
    kind: str
    text: str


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
    clinical_status: Literal["pending_pediatric_review"]
    limits: str
    criterion_f: Literal["pending"]
    etiology: Literal["undetermined"]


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


class KidsCreateRequestDTO(ContractModel):
    consent_given: bool
    age_months: int = Field(ge=0, le=1800)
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

    @model_validator(mode="after")
    def exactly_one_payload(self) -> KidsAnswerRequestDTO:
        present = [self.value is not None, self.absence is not None, self.decisions is not None]
        if sum(present) != 1:
            raise ValueError("exactly one of value, absence and decisions")
        return self


class KidsRewindRequestDTO(ContractModel):
    key: str = Field(min_length=1, max_length=64)
    revision: int = Field(ge=0)
