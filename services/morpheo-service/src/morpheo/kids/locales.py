"""Question and message text in es, en, ca, and fr.

Spanish questions, messages, and closure lines come from the protocol file.
The other three locales live beside it and must cover every id. Option labels
are translated in all four, because the protocol does not label the buttons.
"""

from __future__ import annotations

import json
from functools import lru_cache
from typing import Any

from morpheo.kids.artifact import PROMPTS_DIR, KidsArtifact, Question, kids_artifact

LOCALES = ("es", "en", "ca", "fr")


@lru_cache(maxsize=8)
def locale_bundle(locale: str) -> dict[str, Any]:
    """The translation file for ``locale``. Spanish questions are not in the file."""
    if locale not in LOCALES:
        locale = "es"
    path = PROMPTS_DIR / f"{locale}.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"{path.name} must be an object")
    return raw


@lru_cache(maxsize=1)
def v06_translations() -> dict[str, Any]:
    raw: dict[str, Any] = json.loads((PROMPTS_DIR / "v06.json").read_text(encoding="utf-8"))
    return raw


def v06_text(locale: str, section: str, key: str) -> str:
    return str(v06_translations()[locale][section][key])


def question_text(question: Question, locale: str, age: int | None) -> str:
    """The prompt for this age. A variant replaces the base text inside its band."""
    variant = _variant(question, age)
    if locale == "es":
        if variant is not None:
            return question.variants[variant]
        return question.prompt
    bundle = locale_bundle(locale)
    if variant is not None:
        return str(bundle["variants"][question.id][variant])
    if question.ui and question.id in v06_translations()[locale]["questions"]:
        return v06_text(locale, "questions", question.id)
    return str(bundle["questions"][question.id])


def option_label(question_id: str, option: str, locale: str) -> str:
    bundle = locale_bundle(locale)
    return str(bundle["options"][question_id][option])


def message(artifact: KidsArtifact, key: str, locale: str) -> str:
    if locale == "es":
        return artifact.messages[key]
    if artifact.stages and key in v06_translations()[locale]["messages"]:
        return v06_text(locale, "messages", key)
    return str(locale_bundle(locale)["messages"][key])


def closure_text(rule_id: str, spanish: str, locale: str, *, adaptive: bool = False) -> str:
    if locale == "es":
        return spanish
    if adaptive and rule_id in v06_translations()[locale]["closure"]:
        return v06_text(locale, "closure", rule_id)
    return str(locale_bundle(locale)["closure"][rule_id])


def ui_text(key: str, locale: str) -> str:
    return str(locale_bundle(locale)["ui"][key])


def _variant(question: Question, age: int | None) -> str | None:
    if age is None:
        return None
    for key in question.variants:
        start, end = key.split("-")
        if int(start) <= age <= int(end):
            return key
    return None


def bundle_question_ids(locale: str) -> set[str]:
    if locale == "es":
        return set(kids_artifact().questions)
    return set(locale_bundle(locale)["questions"])
