"""SQLAlchemy ORM models for the Morpheo reference tables (build plan §14).

These persist the versioned clinical reference data — the same content the
engine loads from the artifacts — so that assessment records can reference it
by foreign key (which safety rule fired, which module activated, which source
was cited) and so the schema is auditable. The rows are **seeded from the
artifacts** by a migration; nothing here restates clinical content by hand.

Stage A (Checkpoint 10.2) is the reference layer + gating; the transactional
tables (sessions, answers, claim tokens, snapshots, audit events) land in the
next stage.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from morpheo.infrastructure.db import Base

# Opaque identifiers from the artifact (SAFE-001, INS, L0, CLM-001, SRC-01…)
# are short strings; free text (rule `when`, messages, citations) is TEXT.
_ID = String(64)


class WorkflowMeta(Base):
    """One row: the seeded artifact version stamped on every output (§14a)."""

    __tablename__ = "workflow_meta"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version: Mapped[str] = mapped_column(String(32), nullable=False)
    date: Mapped[str] = mapped_column(String(32), nullable=False)


class RoleDefinition(Base):
    __tablename__ = "role_definitions"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    eligibility: Mapped[str] = mapped_column(Text, nullable=False)
    output_language: Mapped[str] = mapped_column(String(255), nullable=False)

    age_bands: Mapped[list[AgeBand]] = relationship(
        back_populates="role", cascade="all, delete-orphan"
    )


class AgeBand(Base):
    __tablename__ = "age_bands"
    __table_args__ = (UniqueConstraint("role_id", "band", name="uq_age_band"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    role_id: Mapped[str] = mapped_column(_ID, ForeignKey("role_definitions.id"), nullable=False)
    band: Mapped[str] = mapped_column(String(32), nullable=False)

    role: Mapped[RoleDefinition] = relationship(back_populates="age_bands")


class SafetyLevel(Base):
    __tablename__ = "safety_levels"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    color: Mapped[str] = mapped_column(String(32), nullable=False)
    action: Mapped[str] = mapped_column(Text, nullable=False)


class SafetyRule(Base):
    __tablename__ = "safety_rules"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    priority: Mapped[int] = mapped_column(Integer, nullable=False)
    when_condition: Mapped[str] = mapped_column(Text, nullable=False)
    level_id: Mapped[str] = mapped_column(_ID, ForeignKey("safety_levels.id"), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    stop: Mapped[bool] = mapped_column(Boolean, nullable=False)


class ClinicalModule(Base):
    __tablename__ = "clinical_modules"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)

    entry_conditions: Mapped[list[ModuleEntryCondition]] = relationship(
        back_populates="module", cascade="all, delete-orphan"
    )


class ModuleEntryCondition(Base):
    __tablename__ = "module_entry_conditions"
    __table_args__ = (UniqueConstraint("module_id", "phrase", name="uq_module_entry"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    module_id: Mapped[str] = mapped_column(_ID, ForeignKey("clinical_modules.id"), nullable=False)
    phrase: Mapped[str] = mapped_column(String(255), nullable=False)

    module: Mapped[ClinicalModule] = relationship(back_populates="entry_conditions")


class ClinicalSource(Base):
    __tablename__ = "clinical_sources"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    citation: Mapped[str] = mapped_column(Text, nullable=False)
    url: Mapped[str] = mapped_column(Text, nullable=False)
    use: Mapped[str] = mapped_column(Text, nullable=False)


class ClaimRegistryEntry(Base):
    __tablename__ = "claims_registry"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    claim: Mapped[str] = mapped_column(Text, nullable=False)
    audience: Mapped[str] = mapped_column(String(255), nullable=False)
    channel: Mapped[str] = mapped_column(String(255), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    evidence: Mapped[str] = mapped_column(Text, nullable=False)
    replacement: Mapped[str] = mapped_column(Text, nullable=False)
    owner: Mapped[str] = mapped_column(String(255), nullable=False)


class CoreQuestion(Base):
    __tablename__ = "core_questions"

    id: Mapped[str] = mapped_column(_ID, primary_key=True)
    field: Mapped[str] = mapped_column(String(255), nullable=False)
    required: Mapped[bool] = mapped_column(Boolean, nullable=False)
    multi_select: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    allow_unknown: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class ApprovedOutputTemplate(Base):
    __tablename__ = "approved_output_templates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    audience: Mapped[str] = mapped_column(
        String(32), nullable=False
    )  # patient_parent | professional
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    line: Mapped[str] = mapped_column(Text, nullable=False)


class ForbiddenPhrase(Base):
    __tablename__ = "forbidden_phrases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    phrase: Mapped[str] = mapped_column(Text, nullable=False)


# --- Transactional tables (Stage B): the anonymous assessment flow (§14). ---
# No names, addresses, or identifiers ever land here (§14 privacy in the flow):
# a session holds only the role, the minor's age band where relevant, and the
# structured answers/results.


class AssessmentSession(Base):
    __tablename__ = "assessment_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    role: Mapped[str] = mapped_column(_ID, nullable=False)
    age_years: Mapped[int | None] = mapped_column(Integer, nullable=True)
    guardianship_confirmed: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    professional_confirmed: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    base_orientation: Mapped[str] = mapped_column(_ID, nullable=False)
    consent_given: Mapped[bool] = mapped_column(Boolean, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)  # open | claimed
    workflow_version: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )

    answers: Mapped[list[AssessmentAnswer]] = relationship(
        back_populates="session", cascade="all, delete-orphan"
    )


class AssessmentAnswer(Base):
    __tablename__ = "assessment_answers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("assessment_sessions.id"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)  # complaint | signal
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    value: Mapped[str | None] = mapped_column(String(16), nullable=True)  # true|false|unknown
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )

    session: Mapped[AssessmentSession] = relationship(back_populates="answers")


class AssessmentClaimToken(Base):
    __tablename__ = "assessment_claim_tokens"

    token: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("assessment_sessions.id"), nullable=False, unique=True
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    claimed_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


class AssessmentSnapshot(Base):
    """Immutable frozen result, written exactly once at claim. Never updated."""

    __tablename__ = "assessment_snapshots"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    session_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("assessment_sessions.id"), nullable=False, unique=True
    )
    claimed_by: Mapped[str] = mapped_column(String(36), nullable=False)
    result_json: Mapped[str] = mapped_column(Text, nullable=False)
    workflow_version: Mapped[str] = mapped_column(String(32), nullable=False)
    content_version: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


class MorpheoAuditEvent(Base):
    __tablename__ = "morpheo_audit_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


# --- The v2 interview (the embudo v0.2, ADR 0020). ---
# An open session is anonymous; a signed-in person's session is theirs from the
# start (`owner_id`, set by the edge from the session cookie, never by the
# browser). Answers hold health data, free text included (owner decision
# 2026-10-17): never logged, never on the bus, deleted with the session (30-day
# TTL for anonymous sessions, erasure with the account).


class FunnelSession(Base):
    __tablename__ = "funnel_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    consent_given: Mapped[bool] = mapped_column(Boolean, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)  # open|finished|stopped|paused
    content_version: Mapped[str] = mapped_column(String(32), nullable=False)
    rules_version: Mapped[str] = mapped_column(String(32), nullable=False)
    # The language it is held in, fixed when it starts: questions, result and
    # report all read in it (owner decision 2026-11-21).
    locale: Mapped[str] = mapped_column(String(8), nullable=False, server_default="es")
    # Where it is held from, as the edge read it from the IP when it started (ADR
    # 0033): ISO codes only, never the IP. None: started before places existed.
    country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    region: Mapped[str | None] = mapped_column(String(8), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class FunnelAnswer(Base):
    __tablename__ = "funnel_answers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("funnel_sessions.id"), nullable=False, index=True
    )
    step_key: Mapped[str] = mapped_column(String(64), nullable=False)
    value_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    absence: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # A free-text answer or a yes/no note. Health data.
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


# --- The case record of each v2 interview (ADR 0024). ---
# A case is the audit trail of one interview, kept for the legal retention
# period even after the interview itself is deleted (30-day TTL, account
# erasure): deleting the interview only clears `session_id`, the one link to
# a person. No owner id, name or address is ever stored here. The case code is
# random, never derived from anything about the person.


class FunnelCase(Base):
    __tablename__ = "funnel_cases"

    code: Mapped[str] = mapped_column(String(16), primary_key=True)
    # No foreign key on purpose: the case outlives the interview.
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True, unique=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    content_version: Mapped[str] = mapped_column(String(32), nullable=False)
    rules_version: Mapped[str] = mapped_column(String(32), nullable=False)
    # What the last closure showed, for the aggregate statistics (JSON lists).
    main_action: Mapped[str | None] = mapped_column(String(64), nullable=True)
    stopped_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    categories_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    templates_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    alerts_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    started_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now(), index=True
    )
    closed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class FunnelCaseRecord(Base):
    """What one closure of the interview showed, frozen. Never updated."""

    __tablename__ = "funnel_case_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    case_code: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    # Questions as worded, answers as labelled, the result as shown. Health data.
    record_json: Mapped[str] = mapped_column(Text, nullable=False)
    # Rebuilt from the stored answers for an interview closed before cases
    # existed: the current rules, not necessarily what the person saw.
    reconstructed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


class FunnelCaseChange(Base):
    """Answers the person took back (back, or Z1's correction), as they read."""

    __tablename__ = "funnel_case_changes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    case_code: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    withdrawn_json: Mapped[str] = mapped_column(Text, nullable=False)
    changed_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


class FunnelCaseAccess(Base):
    """Every time a case was opened in the console: who, when, and why."""

    __tablename__ = "funnel_case_accesses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    case_code: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    actor_id: Mapped[str] = mapped_column(String(36), nullable=False)
    category: Mapped[str] = mapped_column(String(16), nullable=False)
    justification: Mapped[str] = mapped_column(Text, nullable=False)
    accessed_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )


# --- Morpheo Kids (paediatric funnel, protocol v0.4). ---
# Separate tables from the adult interview. Answers are health data: never
# logged. An anonymous session shares the 30-day TTL; a guardian's session is
# erased with the account.


class KidsSession(Base):
    __tablename__ = "kids_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    consent_given: Mapped[bool] = mapped_column(Boolean, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    content_version: Mapped[str] = mapped_column(String(32), nullable=False)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locale: Mapped[str] = mapped_column(String(8), nullable=False)
    narrative: Mapped[str | None] = mapped_column(Text, nullable=True)
    narrative_done: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    pending_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class KidsAnswer(Base):
    __tablename__ = "kids_answers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kids_sessions.id"), nullable=False, index=True
    )
    question_id: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    value_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=func.now()
    )
