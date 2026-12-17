"""Kids interview over HTTP, on an in-memory database. The engine still decides the step."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from morpheo.infrastructure.models import Base, KidsAnswer, KidsSession, MorpheoAuditEvent
from morpheo.kids.artifact import kids_artifact
from morpheo.main import create_app
from morpheo.settings.config import Settings

BASE = "/internal/v1/kids"
A = kids_artifact()


def _client(**settings: Any) -> TestClient:
    app = create_app(Settings(_env_file=None, ai_extraction_enabled=False, **settings))
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(
        engine,
        tables=[KidsSession.__table__, KidsAnswer.__table__, MorpheoAuditEvent.__table__],
    )
    app.state.session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    app.state.ai = None
    return TestClient(app)


@pytest.fixture
def client() -> Iterator[TestClient]:
    with _client() as test_client:
        yield test_client


def _start(client: TestClient, months: int = 40, locale: str = "es") -> dict[str, Any]:
    response = client.post(
        f"{BASE}/sessions",
        json={
            "consentGiven": True,
            "ageMonths": months,
            "guardianConfirmed": True,
            "locale": locale,
        },
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _answer_value(step: dict[str, Any]) -> object:
    kind = step["type"]
    if kind == "bool":
        return False
    if kind == "enum":
        return step["options"][0]["id"]
    if kind == "clock":
        return "21:00"
    if kind == "text":
        return "sin datos"
    return 0


def _advance_until(client: TestClient, state: dict[str, Any], question_id: str) -> dict[str, Any]:
    seen = state
    for _ in range(80):
        step = seen["step"]
        assert step is not None
        if step["questionId"] == question_id:
            return seen
        response = client.post(
            f"{BASE}/sessions/{seen['sessionId']}/answers",
            json={
                "key": step["key"],
                "revision": seen["revision"],
                "value": _answer_value(step),
            },
        )
        assert response.status_code == 200, response.text
        seen = response.json()
    raise AssertionError(question_id)


def test_under_18_months_starts_on_the_interview_and_not_the_adult_flow(
    client: TestClient,
) -> None:
    state = _start(client, 40, "en")
    assert state["population"] == "kids"
    assert state["instrument"] == "BEARS"
    assert state["step"]["questionId"] == "observer"
    assert state["urgentHelp"]
    assert state["result"] is None


def test_infant_months_select_bisq(client: TestClient) -> None:
    state = _start(client, 8)
    assert state["instrument"] == "BISQ"


def test_eighteen_years_is_handed_to_adults(client: TestClient) -> None:
    response = client.post(
        f"{BASE}/sessions",
        json={"consentGiven": True, "ageMonths": 216, "guardianConfirmed": True},
    )
    assert response.status_code == 409
    assert response.json()["error"]["details"]["reason"] == "adult_handoff"


def test_disabled_flag_refuses_to_start() -> None:
    with _client(kids_funnel_enabled=False) as client:
        response = client.post(
            f"{BASE}/sessions",
            json={"consentGiven": True, "ageMonths": 40, "guardianConfirmed": True},
        )
    assert response.status_code == 404
    assert response.json()["error"]["details"]["reason"] == "kids_disabled"


def test_a_yes_to_danger_stops_with_the_emergency_line(client: TestClient) -> None:
    state = _advance_until(client, _start(client), "danger")
    response = client.post(
        f"{BASE}/sessions/{state['sessionId']}/answers",
        json={"key": "danger", "revision": state["revision"], "value": True},
    )
    assert response.status_code == 200, response.text
    done = response.json()
    assert done["status"] == "stopped"
    assert done["step"] is None
    assert done["result"]["priority"] == "U0"
    assert done["result"]["clinicalStatus"] == "pending_pediatric_review"
    assert done["result"]["criterionF"] == "pending"
    assert done["result"]["messages"] == [A.messages["U0"]]
    assert done["result"]["narrative"] is None


def test_unknown_is_accepted_and_a_second_post_is_idempotent(client: TestClient) -> None:
    state = _start(client)
    asked = state["step"]["questionId"]
    payload = {"key": asked, "revision": state["revision"], "absence": "unknown"}
    first = client.post(f"{BASE}/sessions/{state['sessionId']}/answers", json=payload)
    assert first.status_code == 200, first.text
    again = client.post(f"{BASE}/sessions/{state['sessionId']}/answers", json=payload)
    assert again.status_code == 200, again.text
    assert again.json()["revision"] == first.json()["revision"]
    assert again.json()["step"]["questionId"] != asked


def test_identifying_data_in_free_text_is_refused(client: TestClient) -> None:
    state = _start(client)
    # Walk until the first text question, answering no / zero along the way.
    seen = state
    for _ in range(12):
        step = seen["step"]
        if step["type"] == "text":
            break
        value: object
        if step["type"] == "bool":
            value = False
        elif step["type"] == "int":
            value = 40
        elif step["type"] == "enum":
            value = step["options"][0]["id"]
        else:
            value = 0
        response = client.post(
            f"{BASE}/sessions/{seen['sessionId']}/answers",
            json={"key": step["key"], "revision": seen["revision"], "value": value},
        )
        assert response.status_code == 200, response.text
        seen = response.json()
    assert seen["step"]["type"] == "text"
    refused = client.post(
        f"{BASE}/sessions/{seen['sessionId']}/answers",
        json={
            "key": seen["step"]["key"],
            "revision": seen["revision"],
            "value": "escribeme a ada@example.com",
        },
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["reason"] == "identifying_data"


def test_locales_cover_every_protocol_string() -> None:
    from morpheo.kids.locales import locale_bundle

    option_ids = {
        "perception": {"none", "minor", "major"},
        "placed": {"back", "side", "tummy", "varies"},
        "roll": {"none", "attempt", "one", "both"},
        "observer": {"padre", "madre", "tutor"},
    }
    for locale in ("es", "en", "ca", "fr"):
        bundle = locale_bundle(locale)
        assert set(bundle["options"]) == set(option_ids)
        for name, ids in option_ids.items():
            assert set(bundle["options"][name]) == ids
        assert {"urgent", "limits", "summary"} <= set(bundle["ui"])
    for locale in ("en", "ca", "fr"):
        bundle = locale_bundle(locale)
        assert set(bundle["questions"]) == set(A.questions)
        for question in A.questions.values():
            for key in question.variants:
                assert bundle["variants"][question.id][key]
        assert set(bundle["messages"]) == set(A.messages)
        assert set(bundle["closure"]) == {rule.id for rule in A.closure}
