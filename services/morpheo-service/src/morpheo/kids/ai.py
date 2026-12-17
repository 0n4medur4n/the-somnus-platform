"""The only two uses of a model in Kids.

1. Read a free-text answer and propose structured values the caregiver confirms.
   Evidence must be a verbatim span of their words. A missing fact is not "no".
2. Rephrase the approved family lines. Urgency, routes, and closure stay outside
   the model. U0 and U1 are never sent.

A failed call changes nothing: the interview asks the question, and the report
shows the protocol sentences.
"""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from typing import Any

from morpheo.ai.audit import build_event, log_event
from morpheo.ai.provider import ModelRequest, Provider, ProviderError
from morpheo.ai.pseudonymise import pseudonymise
from morpheo.kids.answers import parse_answer
from morpheo.kids.artifact import Question

_EXTRACT_VERSION = "kids-extract-1"
_NARRATIVE_VERSION = "kids-narrative-1"
_DENY = re.compile(
    r"diagn[oóò]s|maleducad|culpable|desobed|prescriu|prescrib|receta|"
    r"\bdiagnosis\b|\bdiagnosed\b|\bdiagnostic\b",
    re.IGNORECASE,
)

_EXTRACT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "question_id": {"type": "string"},
                    "value": {"type": ["boolean", "string", "number"]},
                    "evidence": {"type": "string"},
                },
                "required": ["question_id", "value", "evidence"],
            },
        },
        "safety_concern": {"type": "string", "enum": ["si", "no", "dudoso"]},
    },
    "required": ["items", "safety_concern"],
}

_NARRATIVE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {"text": {"type": "string"}},
    "required": ["text"],
}


@dataclass(frozen=True)
class Proposal:
    question_id: str
    value: Any
    evidence: str


@dataclass(frozen=True)
class Extraction:
    items: tuple[Proposal, ...]
    safety_concern: str


def extract_text(
    provider: Provider,
    text: str,
    targets: tuple[Question, ...],
) -> Extraction | None:
    """Proposals grounded in ``text``, or None when the call cannot be used."""
    if not text.strip() or not targets:
        return None
    hidden = pseudonymise(text, use_ner=True)
    listed = "\n".join(f"{q.id} ({q.kind}): {q.prompt}" for q in targets)
    request = ModelRequest(
        system=(
            "You extract explicit facts from a caregiver's words about a child's sleep. "
            "Return only facts stated in the text. Never infer a negative, a diagnosis, "
            "a treatment, or an urgency. evidence must be a verbatim substring. "
            "If nothing explicit is present, return an empty list. "
            "safety_concern is si only for an explicit current emergency, dudoso if the "
            "words might describe one, otherwise no."
        ),
        user=f"Questions still open:\n{listed}\n\nText:\n{hidden.text}",
        schema=_EXTRACT_SCHEMA,
        schema_name="kids_extraction",
        text=hidden.text,
        prompt_version=_EXTRACT_VERSION,
    )
    raw, model = _complete(provider, request, purpose="kids_extraccion", markers=hidden.count)
    if raw is None:
        return None
    restored = hidden.restore(raw)
    try:
        payload = json.loads(restored)
    except json.JSONDecodeError:
        return None
    by_id = {question.id: question for question in targets}
    kept: list[Proposal] = []
    discarded = 0
    for item in payload.get("items", []):
        proposal = _keep(item, by_id, text)
        if proposal is None:
            discarded += 1
            continue
        kept.append(proposal)
    concern = payload.get("safety_concern")
    if concern not in {"si", "no", "dudoso"}:
        concern = "dudoso"
    if discarded:
        log_event(
            build_event(
                purpose="kids_extraccion_descartes",
                model=model,
                prompt_version=_EXTRACT_VERSION,
                region=provider.region,
                status="ok",
                request_fingerprint=hidden.text,
                output=None,
                pseudonymised_count=hidden.count,
                items=len(kept),
                discarded=discarded,
                latency_ms=0,
            )
        )
    return Extraction(tuple(kept), concern)


def rephrase_lines(provider: Provider, lines: list[str], locale: str) -> str | None:
    """A plain-language paragraph, or None when it adds a claim the lines do not have."""
    if not lines:
        return None
    joined = "\n".join(f"- {line}" for line in lines)
    request = ModelRequest(
        system=(
            "Rewrite these approved sentences in plain language for a caregiver. "
            f"Write in locale {locale}. Do not add facts, diagnoses, medicines, "
            "or urgency. Do not drop a warning. At most 1200 characters. "
            'Return JSON {"text": "..."}.'
        ),
        user=joined,
        schema=_NARRATIVE_SCHEMA,
        schema_name="kids_narrative",
        text=joined,
        prompt_version=_NARRATIVE_VERSION,
    )
    raw, _model = _complete(provider, request, purpose="kids_informe", markers=0)
    if raw is None:
        return None
    try:
        text = str(json.loads(raw)["text"]).strip()
    except (json.JSONDecodeError, KeyError, TypeError):
        return None
    if not text or len(text) > 1200 or _DENY.search(text):
        return None
    return text


def _keep(item: Any, by_id: dict[str, Question], source: str) -> Proposal | None:
    if not isinstance(item, dict):
        return None
    qid = item.get("question_id")
    evidence = item.get("evidence")
    if not isinstance(qid, str) or qid not in by_id:
        return None
    if not isinstance(evidence, str) or not evidence or evidence not in source:
        return None
    parsed = parse_answer(by_id[qid], item.get("value"), None)
    if isinstance(parsed, str):
        return None
    _status, value = parsed
    return Proposal(qid, value, evidence)


def _complete(
    provider: Provider, request: ModelRequest, *, purpose: str, markers: int
) -> tuple[str | None, str]:
    started = time.perf_counter()
    status = "ok"
    output: str | None = None
    try:
        reply = provider.complete(request)
        output = reply.text
        model = reply.model
    except ProviderError as exc:
        status = exc.code
        model = provider.model
    except Exception:
        status = "provider_error"
        model = provider.model
    log_event(
        build_event(
            purpose=purpose,
            model=model,
            prompt_version=request.prompt_version,
            region=provider.region,
            status=status,
            request_fingerprint=request.text,
            output=output,
            pseudonymised_count=markers,
            items=0,
            discarded=0,
            latency_ms=int((time.perf_counter() - started) * 1000),
        )
    )
    if status != "ok":
        return None, model
    return output, model
