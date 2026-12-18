"""Adapt the versioned questionnaire controls to the shared HTTP contract."""

from __future__ import annotations

from morpheo.kids.artifact import ClosureRule, Question, Status
from morpheo.kids.locales import closure_text, option_label, v06_text
from morpheo.schemas.kids import KidsAbsenceOptionDTO, KidsFieldDTO, KidsOptionDTO, KidsUiDTO


def _absences(
    statuses: list[Status], locale: str, question: Question | None = None
) -> list[KidsAbsenceOptionDTO]:
    result: list[KidsAbsenceOptionDTO] = []
    for status in statuses:
        if status == "known":
            continue
        key = status
        if status == "declined" and question and question.ui and question.ui.skip_label:
            label = (
                question.ui.skip_label
                if locale == "es"
                else v06_text(locale, "labels", "story.skip")
            )
        else:
            label = v06_text(locale, "labels", key)
        result.append(KidsAbsenceOptionDTO(id=status, label=label))
    return result


def adaptive_options(
    question: Question, locale: str, closure: tuple[ClosureRule, ...]
) -> list[KidsOptionDTO]:
    ui = question.ui
    if ui is None:
        return []
    if ui.options_from:
        return [
            KidsOptionDTO(id=rule.id, label=closure_text(rule.id, rule.text, locale, adaptive=True))
            for rule in closure
            if rule.kind in {"route", "habit"}
        ]
    result: list[KidsOptionDTO] = []
    for option in ui.options:
        option_id = str(option.value).lower() if isinstance(option.value, bool) else option.value
        label = option.label
        if locale != "es":
            if question.id in {"perception", "placed", "roll"}:
                label = option_label(question.id, option_id, locale)
            elif isinstance(option.value, bool) and question.id not in {"diary", "confirm"}:
                label = v06_text(locale, "labels", option_id)
            else:
                label = v06_text(locale, "labels", f"{question.id}.{option_id}")
        result.append(KidsOptionDTO(id=option_id, label=label, exclusive=option.exclusive))
    return result


def adaptive_ui(question: Question, locale: str) -> KidsUiDTO:
    ui = question.ui
    assert ui is not None
    fields = [
        KidsFieldDTO(
            id=field.id,
            label=field.label
            if locale == "es"
            else v06_text(locale, "labels", f"{question.id}.{field.id}"),
            component=field.component,
            required=field.required,
            absences=_absences(field.allowed_statuses, locale),
            max_length=field.max_length,
            minimum=field.min,
            units=[
                KidsOptionDTO(id=unit, label=v06_text(locale, "labels", unit))
                for unit in field.units
            ],
        )
        for field in ui.fields
    ]
    return KidsUiDTO(
        component=ui.component,
        absences=_absences(ui.allowed_statuses, locale, question),
        max_length=ui.max_length,
        max_selected=ui.max_selected,
        other_detail_max_length=ui.other_detail.max_length if ui.other_detail else None,
        step=ui.step,
        fields=fields,
    )


def validate_v06_locales(questions: dict[str, Question]) -> None:
    from morpheo.kids.locales import LOCALES, question_text

    for locale in LOCALES:
        for question in questions.values():
            question_text(question, locale, None)
            for band in question.variants:
                question_text(question, locale, int(band.split("-")[0]))
            adaptive_ui(question, locale)
            adaptive_options(question, locale, ())
