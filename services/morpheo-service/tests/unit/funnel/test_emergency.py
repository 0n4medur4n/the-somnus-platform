"""Emergency numbers by place (ADR 0033, owner decision 2026-12-06).

The red button and the approved safety texts give the numbers of the place the
interview is held from; a place we cannot name gets 112 and no crisis line is
promised; an interview from before places keeps Spain's numbers unchanged.
"""

from __future__ import annotations

import copy
import json
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from morpheo.funnel.artifact import FunnelArtifactError
from morpheo.funnel.emergency import (
    DIRECTORY_FILE,
    LEGACY,
    UNKNOWN,
    Place,
    directory,
    parse,
    parse_place,
    placed,
)
from morpheo.funnel.informe import build
from morpheo.funnel.interview import Answer, Interview
from morpheo.funnel.locales import LOCALES, bundle
from morpheo.funnel.rules import evaluate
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
from morpheo.settings.config import Settings

BASE = "/internal/v1/funnel"
RAW = json.loads(DIRECTORY_FILE.read_text(encoding="utf-8"))
YES = Answer(value="si")
# An adult who says S4 = Sí at the end: the safety text names the crisis line.
S4_YES = {
    "AGE": Answer(value=40),
    "SEX": Answer(value="mujer"),
    "S1@end": Answer(value="no"),
    "S4@end": YES,
}


def _s4_text(locale: str, place: Place) -> str:
    artifact = bundle(locale).artifact
    artifact = artifact if place.legacy else placed(artifact, place)
    # evaluate() refuses a text with words from outside the approved fragments.
    result = evaluate(artifact, S4_YES)
    return dict(result.texts)["T_SEGURIDAD"]


# --- the directory ---


def test_every_number_has_an_official_source_and_every_language() -> None:
    for code, entry in RAW["countries"].items():
        for contact in entry["contacts"]:
            assert contact["source"].startswith("https://"), (code, contact["number"])
            assert set(contact["name"]) == set(LOCALES)


@pytest.mark.parametrize("locale", LOCALES)
def test_spain_is_what_the_texts_said_before_places(locale: str) -> None:
    """An interview with no place keeps exactly the approved 112 and 024 texts."""
    resources = bundle(locale).artifact.engine["resources"]
    assert directory().resources(LEGACY, locale) == {
        "EMERGENCIA": resources["EMERGENCIA"],
        "S4_extra": resources["S4_extra"],
    }


@pytest.mark.parametrize(
    ("header", "place"),
    [
        ("ES-CT", Place("ES", "ES-CT")),
        ("fr", Place("FR", None)),
        ("--", Place(UNKNOWN, None)),
        ("", Place(UNKNOWN, None)),
        ("not a place", Place(UNKNOWN, None)),
        (None, Place(UNKNOWN, None)),
    ],
)
def test_the_place_header_is_codes_only(header: str | None, place: Place) -> None:
    assert parse_place(header) == place


def test_catalonia_adds_its_health_line_and_madrid_does_not() -> None:
    numbers = lambda region: [c.number for c in directory().contacts(Place("ES", region), "es")]  # noqa: E731
    assert numbers("ES-CT") == ["112", "061", "024"]
    assert numbers("ES-MD") == ["112", "024"]
    assert numbers(None) == ["112", "024"]


def test_an_unknown_place_gets_112_and_no_crisis_line() -> None:
    for place in (Place(UNKNOWN, None), Place("JP", None)):
        assert [c.number for c in directory().contacts(place, "es")] == ["112"]
        assert directory().resources(place, "es") == {"EMERGENCIA": "112", "S4_extra": None}


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (lambda d: d["countries"]["FR"]["contacts"][2].pop("source"), "official https source"),
        (lambda d: d["countries"]["FR"]["contacts"][0]["name"].pop("ca"), "a name in each"),
        (lambda d: d["countries"]["FR"]["crisis"]["s4"].update(es="llame al 3114"), "start with"),
        (lambda d: d["countries"]["FR"].update(emergency="999"), "first contact"),
        (lambda d: d["unknown"].update(crisis={"number": "1", "s4": {}}), "no crisis line"),
    ],
)
def test_the_loader_refuses_a_directory_that_could_mislead(change: Any, message: str) -> None:
    raw = copy.deepcopy(RAW)
    change(raw)
    with pytest.raises(FunnelArtifactError, match=message):
        parse(raw)


AMERICAS = (
    "CA", "MX", "GT", "SV", "HN", "NI", "CR", "PA", "CU", "DO", "PR", "HT",
    "CO", "VE", "EC", "PE", "BO", "CL", "AR", "UY", "PY", "BR",
)  # fmt: skip


@pytest.mark.parametrize("code", AMERICAS)
def test_canada_latin_america_and_puerto_rico_are_placed(code: str) -> None:
    """Owner, 06/12/2026: Canada and all of Latin America (and Puerto Rico)."""
    place = Place(code, None)
    assert directory().known(place)
    for locale in LOCALES:
        contacts = directory().contacts(place, locale)
        assert contacts[0].kind == "emergency"
        assert contacts[0].number == RAW["countries"][code]["emergency"]


def test_a_short_code_with_an_asterisk_is_a_number() -> None:
    assert [c.number for c in directory().contacts(Place("CL", None), "es")] == [
        "131",
        "133",
        "*4141",
    ]


# --- the safety texts speak of the place's numbers ---


def test_the_s4_text_names_the_places_crisis_line() -> None:
    assert "3114" in _s4_text("fr", Place("FR", None))
    assert "988" in _s4_text("en", Place("US", None)) and "911" in _s4_text("en", Place("US", None))
    assert "024" in _s4_text("es", LEGACY)


def test_the_americas_s4_texts_name_their_lines() -> None:
    chile = _s4_text("es", Place("CL", None))
    assert "*4141" in chile and "131" in chile
    assert "800 911 2000" in _s4_text("es", Place("MX", None))
    assert "988" in _s4_text("fr", Place("CA", None))
    assert "0800 999 0091" in _s4_text("ca", Place("AR", None))


def test_a_line_without_24_hours_is_on_the_button_but_not_in_the_s4_text() -> None:
    """Colombia's 106: some departments answer it in office hours; SEG-S4 promises 24 h."""
    text = _s4_text("es", Place("CO", None))
    assert "106" not in text and "123" in text
    assert "106" in [c.number for c in directory().contacts(Place("CO", None), "es")]


@pytest.mark.parametrize("locale", LOCALES)
def test_without_a_crisis_line_the_s4_text_promises_none(locale: str) -> None:
    text = _s4_text(locale, Place("IT", None))
    assert "112" in text
    assert "{" not in text and "024" not in text
    spanish = _s4_text("es", Place(UNKNOWN, None))
    assert spanish == (
        "Lo que describe necesita atención antes de seguir hablando de hábitos de sueño. "
        "No tiene que pasar por esto a solas. Si siente que el peligro es inmediato, "
        "llame al 112. Podemos retomar esta conversación después."
    )


def test_the_report_lists_the_crisis_line_only_where_there_is_one() -> None:
    answers = {**S4_YES, "S4@end": Answer(value="no"), "S2@end": Answer(value="no")}
    for place, expected in ((Place("FR", None), ["S4_extra"]), (Place("IT", None), [])):
        b = bundle("es")
        artifact = placed(b.artifact, place)
        result = evaluate(artifact, answers)
        report = build(artifact, b.catalogue, b.informe, Interview(artifact, answers), result)
        if report is not None:
            assert [r.code for r in report.resources] == expected


# --- over HTTP ---


@pytest.fixture
def app_client() -> Iterator[tuple[TestClient, Any]]:
    app = create_app(Settings(_env_file=None, FUNNEL_LOCALES="es,ca,en,fr"))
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
    with TestClient(app) as client:
        yield client, engine


def _start(client: TestClient, place: str | None, locale: str = "es") -> dict[str, Any]:
    headers = {} if place is None else {"X-Somnus-Place": place}
    response = client.post(
        f"{BASE}/sessions", json={"consentGiven": True, "locale": locale}, headers=headers
    )
    assert response.status_code == 200, response.text
    state: dict[str, Any] = response.json()
    return state


def test_the_state_carries_the_places_numbers(app_client: tuple[TestClient, Any]) -> None:
    client, engine = app_client
    state = _start(client, "ES-CT", "ca")
    emergency = state["emergency"]
    assert (emergency["known"], emergency["country"], emergency["region"]) == (True, "ES", "ES-CT")
    assert [(c["number"], c["kind"]) for c in emergency["contacts"]] == [
        ("112", "emergency"),
        ("061", "health"),
        ("024", "crisis"),
    ]
    assert emergency["contacts"][0]["label"] == "Emergències"
    # Stored as codes with the interview; read again, it is the same place.
    with Session(engine) as db:
        row = db.get(FunnelSession, state["sessionId"])
        assert row is not None and (row.country, row.region) == ("ES", "ES-CT")
    again = client.get(f"{BASE}/sessions/{state['sessionId']}").json()
    assert again["emergency"] == emergency


def test_an_unplaced_connection_gets_112(app_client: tuple[TestClient, Any]) -> None:
    client, _ = app_client
    emergency = _start(client, "--")["emergency"]
    assert emergency["known"] is False and emergency["country"] is None
    assert [c["number"] for c in emergency["contacts"]] == ["112"]


def test_without_the_header_the_interview_is_spains_as_before(
    app_client: tuple[TestClient, Any],
) -> None:
    client, engine = app_client
    state = _start(client, None)
    assert state["emergency"]["country"] == "ES" and state["emergency"]["known"] is True
    assert [c["number"] for c in state["emergency"]["contacts"]] == ["112", "024"]
    with Session(engine) as db:
        row = db.get(FunnelSession, state["sessionId"])
        assert row is not None and (row.country, row.region) == (None, None)
