"""Who answers is chosen on the start screen, once; "Atrás" walks back one question at a time."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from morpheo.infrastructure.models import Base, KidsAnswer, KidsSession, MorpheoAuditEvent
from morpheo.kids.artifact import kids_v06_artifact
from morpheo.kids.vignettes import default_answer, reply_for, run_all
from morpheo.main import create_app
from morpheo.schemas.kids import KidsStepDTO
from morpheo.settings.config import Settings

BASE = "/internal/v1/kids/sessions"
START = {"ageMonths": 84, "guardianConfirmed": True, "consentGiven": True, "childSex": "hombre"}


@pytest.fixture
def client() -> Iterator[TestClient]:
    app = create_app(Settings(_env_file=None, ai_extraction_enabled=False, kids_v06_enabled=True))
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(
        engine,
        tables=[KidsSession.__table__, KidsAnswer.__table__, MorpheoAuditEvent.__table__],
    )
    app.state.session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    app.state.ai = None
    with TestClient(app) as test_client:
        yield test_client


def _post(client: TestClient, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    response = client.post(f"{BASE}{path}", json=body) if body else client.post(f"{BASE}{path}")
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def _answer_quietly(client: TestClient, state: dict[str, Any]) -> dict[str, Any]:
    step = KidsStepDTO.model_validate(state["step"])
    value = default_answer(step.question_id, 84, kids_v06_artifact(), step)
    body = {"key": step.key, "revision": state["revision"], **reply_for(step, value)}
    return _post(client, f"/{state['sessionId']}/answers", body)


def test_who_answers_on_the_start_screen_is_not_asked_again(client: TestClient) -> None:
    state = _post(client, "", {**START, "respondent": "father"})
    assert state["step"]["questionId"] != "respondent"
    assert state["step"]["questionId"] == "story"


def test_without_who_answers_the_engine_still_asks_it(client: TestClient) -> None:
    state = _post(client, "", START)
    assert state["step"]["questionId"] == "respondent"


@pytest.mark.parametrize("who", ["child", "declined", "", "MOTHER"])
def test_who_answers_must_be_an_authorised_adult(client: TestClient, who: str) -> None:
    response = client.post(BASE, json={**START, "respondent": who})
    assert response.status_code in (400, 422), response.text


def test_back_on_the_first_question_serves_it_again(client: TestClient) -> None:
    state = _post(client, "", {**START, "respondent": "guardian"})
    again = _post(client, f"/{state['sessionId']}/back")
    # The app reads "same question" as "go to the start screen".
    assert again["step"]["key"] == state["step"]["key"]
    assert again["status"] == "open"


def test_repeated_back_walks_further_back_each_time(client: TestClient) -> None:
    state = _post(client, "", {**START, "respondent": "mother"})
    served: list[str] = []
    for _ in range(5):
        served.append(state["step"]["questionId"])
        state = _answer_quietly(client, state)
        assert state["step"] is not None
    landed: list[str] = []
    for _ in range(3):
        state = _post(client, f"/{state['sessionId']}/back")
        landed.append(state["step"]["questionId"])
    assert landed == list(reversed(served))[:3]
    assert "respondent" not in landed


def test_vignette_runner_finds_no_blank_repeat_story_back_or_error() -> None:
    runs = run_all()  # the protocol's flow tests plus the Kids vignettes
    assert len(runs) >= 50
    broken = [
        f"{run.id}: {kind} {detail}"
        for run in runs
        for kind, detail in run.findings
        if kind in {"BLANK", "REPEAT", "STORY", "BACK", "ERROR"}
    ]
    assert broken == []
