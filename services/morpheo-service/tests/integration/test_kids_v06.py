"""Replay synthetic Kids interviews through FastAPI and the migrated MySQL database."""

from __future__ import annotations

import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import Any, ClassVar, Literal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from morpheo.ai.provider import ModelReply, ModelRequest
from morpheo.application.kids_service import KidsService
from morpheo.infrastructure.models import KidsAnswer, KidsSession, MorpheoAuditEvent
from morpheo.kids.artifact import V06_FILE, V06_VERSION, kids_artifact, kids_v06_artifact
from morpheo.kids.engine import center_minutes
from morpheo.kids.v06_ui import validate_v06_locales
from morpheo.main import create_app
from morpheo.schemas.kids import KidsCreateRequestDTO
from morpheo.settings.config import Settings, load_settings

URL = "/internal/v1/kids/sessions"
OWNER = "synthetic-kids-guardian"
HEADERS = {"X-Somnus-Actor-Id": OWNER}
ART = kids_v06_artifact()
FLOW_TESTS = json.loads(V06_FILE.read_text(encoding="utf-8"))["flow_tests"]


@pytest.fixture
def client(engine: Engine) -> Iterator[TestClient]:
    with _client() as test_client:
        yield test_client


def _client(
    *, enabled: bool | None = True, env: Literal["test", "production"] = "test"
) -> TestClient:
    config = Settings(
        _env_file=None,
        env=env,
        database_url=load_settings().database_url,
        ai_extraction_enabled=False,
        kids_v06_enabled=enabled,
    )
    return TestClient(create_app(config))


def _start(client: TestClient, age: int = 84) -> dict[str, Any]:
    response = client.post(
        URL,
        headers=HEADERS,
        json={"ageMonths": age, "guardianConfirmed": True, "consentGiven": True},
    )
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def _submit(client: TestClient, state: dict[str, Any], reply: dict[str, Any]) -> dict[str, Any]:
    response = client.post(
        f"{URL}/{state['sessionId']}/answers",
        headers=HEADERS,
        json={"key": state["step"]["key"], "revision": state["revision"], **reply},
    )
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def _default(qid: str, age: int) -> Any:
    overrides = {
        "sex": None,
        "respondent": "mother",
        "story": None,
        "placed": "back",
        "roll": "none",
        "night": center_minutes(age, ART) or 600,
        "nap": 0,
        "waso": 0,
        "wakes": 0,
        "latency": 10,
        "perception": "none",
        "can_prepare": True,
        "frequency": 0,
        "days": 0,
        "opportunity": True,
        "diary": True,
        "lights": "21:00",
        "onset": "21:10",
        "rise": "07:00",
        "free": {
            "onset": {"status": "known", "value": "22:00"},
            "rise": {"status": "known", "value": "08:00"},
        },
        "episode": {
            "description": {"status": "known", "value": "Se sienta y mueve los brazos"},
            "duration": {"status": "unknown", "value": None},
        },
        "goal": None,
        "observer": ["mother"],
        "barrier": ["none"],
        "relief": ["family"],
        "description": None,
        "support": None,
        "meds": None,
        "summary": True,
        "confirm": True,
    }
    return overrides.get(qid, False)


def _play(
    client: TestClient,
    state: dict[str, Any],
    patch: dict[str, Any],
    *,
    until: str | None = None,
) -> tuple[dict[str, Any], list[str]]:
    asked: list[str] = []
    for _ in range(75):
        step = state["step"]
        if step is None or step["questionId"] == until:
            return state, asked
        qid = step["questionId"]
        asked.append(step["key"])
        if qid == "confirm_extraction":
            reply = {
                "decisions": [
                    {"id": item["id"], "decision": "confirmado", "value": None}
                    for item in step["extraction"]["items"]
                ]
            }
        else:
            value = patch.get(step["key"], patch.get(qid, _default(qid, patch.get("age", 84))))
            if value is None:
                options = {choice["id"] for choice in step["ui"]["absences"]}
                absence = "unknown" if "unknown" in options else "declined"
                reply = {"absence": absence}
            else:
                reply = {"value": value}
        state = _submit(client, state, reply)
    pytest.fail("the Kids interview did not reach the requested step")


@pytest.mark.parametrize(
    "case",
    [
        item
        for item in FLOW_TESTS
        if not item.get("confirmed_from_story")
        and not item.get("context")
        and item["id"] != "C10_unknown_history"
    ],
    ids=lambda item: item["id"],
)
def test_attachment_scenarios_on_the_real_service(client: TestClient, case: dict[str, Any]) -> None:
    patch, expected = case["patch"], case["expect"]
    state, asked = _play(client, _start(client, patch.get("age", 84)), patch)
    assert len(asked) == len(set(asked))
    result = state["result"]
    assert result["version"] == ART.version
    assert result["contentSha256"] == ART.sha256
    assert set(expected.get("must_ask", ())) <= set(asked)
    assert not set(expected.get("must_skip", ())) & set(asked)
    assert set(expected.get("routes_include", ())) <= set(result["routes"])
    for key in ("screen", "priority", "completeness"):
        if key in expected:
            assert result[key] == expected[key]
    if "pattern" in expected:
        assert result["assessment"]["pattern"] == expected["pattern"]
    if "matched_ids" in expected:
        assert result["assessment"]["actions"]["matchedIds"] == expected["matched_ids"]


class FixtureStory:
    model = "synthetic-fixture"
    region = "eu"
    facts: ClassVar[dict[str, tuple[bool | int, str]]] = {
        "bed": (True, "Le cuesta dormirse"),
        "impact": (True, "Le afecta durante el día"),
        "frequency": (5, "Le ocurre cinco noches por semana"),
        "months": (True, "Tanto la dificultad como el impacto duran tres meses"),
    }

    def __init__(self) -> None:
        self.requests: list[ModelRequest] = []

    def complete(self, request: ModelRequest) -> ModelReply:
        self.requests.append(request)
        if request.schema_name == "kids_narrative":
            return ModelReply(json.dumps({"text": request.text.splitlines()[0][2:]}), self.model)
        assert request.schema_name == "kids_extraction"
        return ModelReply(
            json.dumps(
                {
                    "safety_concern": "no",
                    "items": [
                        {"question_id": key, "value": value, "evidence": evidence}
                        for key, (value, evidence) in self.facts.items()
                    ],
                }
            ),
            self.model,
        )


def test_seven_year_old_reuses_confirmed_inputs_and_never_asks_preterm(
    client: TestClient,
    engine: Engine,
) -> None:
    client.app.state.ai = SimpleNamespace(provider=FixtureStory())
    story = ". ".join(evidence for _, evidence in FixtureStory.facts.values())
    patch = {"age": 84, "story": story, "days": 5, "diary": False}
    done, asked = _play(client, _start(client), patch)
    assert {"story", "confirm_extraction", "opportunity", "days", "diary"} <= set(asked)
    assert not {"preterm", "concern", "bed", "impact", "frequency", "months", "development"} & set(
        asked
    )
    assert done["result"]["routes"] == ["I"]
    assert done["result"]["assessment"]["pattern"] is True
    assert done["result"]["diaryStatus"] == "declined"
    with Session(engine) as db:
        audit = db.scalar(
            select(MorpheoAuditEvent).where(
                MorpheoAuditEvent.session_id == done["sessionId"],
                MorpheoAuditEvent.event_type == "kids.session.resolved",
            )
        )
    assert audit is not None
    trace = json.loads(audit.payload_json)
    assert trace["contentSha256"] == ART.sha256
    preterm = next(item for item in trace["questions"] if item["questionId"] == "preterm")
    assert preterm["stage"] == "BISQ"
    assert preterm["skippedReason"] == "condition"
    assert story not in audit.payload_json


def test_reply_must_match_allowed_states_and_concurrent_retries_are_safe(
    client: TestClient,
    engine: Engine,
) -> None:
    state, _ = _play(client, _start(client), {}, until="danger")
    step = state["step"]
    assert {option["id"] for option in step["ui"]["absences"]} == {"unknown", "declined"}
    url = f"{URL}/{state['sessionId']}/answers"
    base = {"key": step["key"], "revision": state["revision"]}
    assert (
        client.post(url, headers=HEADERS, json={**base, "absence": "not_observed"}).status_code
        == 422
    )
    assert client.get(f"{URL}/{state['sessionId']}").status_code == 404
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda _: client.post(url, headers=HEADERS, json={**base, "value": False}), range(2)
            )
        )
    assert [response.status_code for response in results] == [200, 200]
    assert results[0].json()["revision"] == results[1].json()["revision"]
    assert client.post(url, headers=HEADERS, json={**base, "value": True}).status_code == 409
    with Session(engine) as db:
        stored = list(
            db.scalars(
                select(KidsAnswer).where(
                    KidsAnswer.session_id == state["sessionId"],
                    KidsAnswer.question_id == "danger",
                )
            )
        )
    assert len(stored) == 1


def test_correction_reuses_answers_and_invalidates_infant_questions(
    client: TestClient,
    engine: Engine,
) -> None:
    initial = _start(client, 18)
    done, asked = _play(client, initial, {"age": 18})
    assert "preterm" in asked
    assert done["result"]["confirmed"]
    response = client.post(
        f"{URL}/{done['sessionId']}/rewind",
        headers=HEADERS,
        json={"key": "age", "revision": done["revision"]},
    )
    assert response.status_code == 200, response.text
    corrected = _submit(client, response.json(), {"value": 84})
    done, asked = _play(client, corrected, {"age": 84, "bed": True})
    assert "bed" in asked
    assert not {"danger", "today", "respondent", "story", "preterm", "difficulty", "concern"} & set(
        asked
    )
    assert done["result"]["instrument"] == "BEARS"
    with Session(engine) as db:
        history = list(
            db.scalars(
                select(KidsAnswer)
                .where(
                    KidsAnswer.session_id == initial["sessionId"],
                    KidsAnswer.question_id == "preterm",
                )
                .order_by(KidsAnswer.id)
            )
        )
    assert [entry.status for entry in history] == ["known", "superseded"]


def test_insufficient_opportunity_opens_hours_and_drops_chronicity(client: TestClient) -> None:
    patch = {"bed": True, "impact": True, "opportunity": False, "frequency": 5, "days": 5}
    state, asked = _play(client, _start(client), patch)
    assert state["result"]["routes"] == ["I", "H"]
    assert asked.index("opportunity") < asked.index("better") < asked.index("diary")
    assert "months" not in asked


def test_severe_impact_without_oxygen_signal_does_not_trigger_compound_rule(
    client: TestClient,
) -> None:
    done, asked = _play(client, _start(client), {"impact": True, "severe": True})
    assert done["result"]["priority"] == "U2"
    assert "recurrent" not in asked


def test_safety_recheck_and_notice_before_diary(client: TestClient) -> None:
    state, _ = _play(client, _start(client), {"pauses": True}, until="diary")
    assert ART.messages["U2"] in state["notices"]
    check, _ = _play(client, _start(client), {}, until="harm")
    check = _submit(client, check, {"value": True})
    assert check["step"]["key"] == "recheck:danger"
    final = _submit(client, check, {"value": True})
    assert final["status"] == "stopped"
    assert final["result"]["messages"] == [ART.messages["U0"]]


def test_unavailable_infant_sleep_space_rechecks_safety(client: TestClient) -> None:
    patch = {"age": 5, "placed": "tummy"}
    immediate, _ = _play(client, _start(client, 5), patch, until="wrapped")
    assert ART.closure[0].text in immediate["notices"]
    check, _ = _play(client, immediate, patch, until="can_prepare")
    check = _submit(client, check, {"value": False})
    assert check["step"]["key"] == "recheck:danger"
    assert ART.messages["barrier"] in check["notices"]
    check = _submit(client, check, {"value": False})
    assert check["step"]["key"] == "recheck:today"
    stopped = _submit(client, check, {"value": True})
    assert stopped["result"]["priority"] == "U1"


def test_partial_episode_fields_and_declined_goals(client: TestClient) -> None:
    state, _ = _play(client, _start(client), {"events": True, "screens": True}, until="episode")
    step = state["step"]
    assert [field["id"] for field in step["ui"]["fields"]] == ["description", "duration", "after"]
    values = {"description": {"status": "known", "value": "Se sienta y mueve los brazos"}}
    path = f"{URL}/{state['sessionId']}/answers"
    rejected = client.post(
        path,
        headers=HEADERS,
        json={
            "revision": state["revision"],
            "key": "episode",
            "value": values,
        },
    )
    assert rejected.status_code == 422
    values["duration"] = {"status": "not_observed", "value": None}
    state = _submit(client, state, {"value": values})
    state, _ = _play(client, state, {"screens": True}, until="goal")
    assert {option["id"] for option in state["step"]["options"]} == {"screens", "support_N"}
    assert [option["id"] for option in state["step"]["ui"]["absences"]] == ["declined"]
    state = _submit(client, state, {"absence": "declined"})
    done, _ = _play(client, state, {})
    assert done["result"]["assessment"]["actions"]["selectedIds"] == []


def test_pediatric_diary_acceptance_creates_one_task(client: TestClient, engine: Engine) -> None:
    state, _ = _play(client, _start(client), {"snore": True}, until="diary")
    schedule = _submit(client, state, {"value": True})
    retry = _submit(client, state, {"value": True})
    assert schedule["revision"] == retry["revision"]
    with Session(engine) as db:
        rows = list(
            db.scalars(
                select(KidsAnswer).where(
                    KidsAnswer.session_id == state["sessionId"],
                    KidsAnswer.question_id == "diary_task",
                )
            )
        )
    assert len(rows) == 1
    done, _ = _play(client, schedule, {})
    assert done["result"]["diaryStatus"] == "accepted"
    diary = f"{URL}/{state['sessionId']}/diary"
    assert client.get(diary).status_code == 404
    assert client.get(diary, headers=HEADERS).json()["review"]["validDays"] == 0
    entry = {
        "localDate": "2026-12-17",
        "timezone": "UTC",
        "dayType": "school",
        "observer": "mother",
        "bed": "2026-12-16T21:00:00Z",
        "attempt": "2026-12-16T21:05:00Z",
        "onset": "2026-12-16T21:25:00Z",
        "finalWake": "2026-12-17T07:25:00Z",
        "rise": "2026-12-17T07:35:00Z",
        "napIntervals": [],
        "wakeIntervals": [{"start": "2026-12-17T02:00:00Z", "end": "2026-12-17T02:20:00Z"}],
        "notes": {"mood": "Impaciente al levantarse"},
    }
    rejected = client.post(diary, headers=HEADERS, json={**entry, "notes": {"mood": "a@b.example"}})
    assert rejected.status_code == 422
    saved = client.post(diary, headers=HEADERS, json=entry)
    assert saved.status_code == 200, saved.text
    assert saved.json()["review"]["total"]["meanMinutes"] == 580
    assert client.post(diary, headers=HEADERS, json=entry).json() == saved.json()
    assert client.get(f"{URL}/{state['sessionId']}", headers=HEADERS).json() == done


def test_existing_session_uses_its_original_artifact(client: TestClient, engine: Engine) -> None:
    with _client(enabled=False) as legacy:
        state = _start(legacy)
    assert state["step"]["ui"] is None
    response = client.get(f"{URL}/{state['sessionId']}", headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json() == state
    with Session(engine) as db:
        row = db.get(KidsSession, state["sessionId"])
        assert row and row.content_version == kids_artifact().version
        assert row.content_sha256 == kids_artifact().sha256


def test_public_kids_uses_morpheo_ai_for_free_text_and_report(engine: Engine) -> None:
    provider = FixtureStory()
    provider.region = "us"
    story = ". ".join(evidence for _, evidence in provider.facts.values())
    with _client(enabled=None, env="production") as public:
        public.app.state.ai = SimpleNamespace(provider=provider)
        done, asked = _play(
            public, _start(public), {"age": 84, "story": story, "days": 5, "diary": False}
        )
        assert "confirm_extraction" in asked
        assert not {"preterm", "bed", "impact", "frequency", "months"} & set(asked)
        result = done["result"]
        assert [request.schema_name for request in provider.requests] == [
            "kids_extraction",
            "kids_narrative",
        ]
        assert provider.requests[1].text == "\n".join(f"- {line}" for line in result["messages"])
        assert story not in provider.requests[1].text
        assert result["narrative"] == result["messages"][0]

        resumed = public.get(f"{URL}/{done['sessionId']}", headers=HEADERS)
        assert resumed.status_code == 200
        assert resumed.json()["result"]["narrative"] == result["narrative"]
        danger, _ = _play(public, _start(public), {}, until="danger")
        stopped = _submit(public, danger, {"value": True})["result"]
        assert stopped["priority"] == "U0"
        assert stopped["narrative"] is None
        assert len(provider.requests) == 2


@pytest.mark.parametrize(
    ("child_sex", "status", "value"),
    [
        ("mujer", "known", "mujer"),
        ("hombre", "known", "hombre"),
        ("unknown", "unknown", None),
        ("declined", "declined", None),
    ],
)
def test_child_sex_is_stored_in_the_kids_evaluation(
    client: TestClient, engine: Engine, child_sex: str, status: str, value: str | None
) -> None:
    response = client.post(
        URL,
        headers=HEADERS,
        json={
            "ageMonths": 84,
            "guardianConfirmed": True,
            "consentGiven": True,
            "childSex": child_sex,
        },
    )
    assert response.status_code == 200
    state = response.json()
    assert state["step"]["key"] == "respondent"
    assert state["revision"] == 2
    with Session(engine) as db:
        answer = db.scalar(
            select(KidsAnswer).where(
                KidsAnswer.session_id == state["sessionId"], KidsAnswer.question_id == "sex"
            )
        )
    assert answer is not None and answer.status == status
    assert (json.loads(answer.value_json) if answer.value_json is not None else None) == value


def test_protocol_serves_sex_after_age_when_not_confirmed(client: TestClient) -> None:
    entry = ART.groups["ENTRY"]
    age_index = entry.index("age")
    assert entry[age_index + 1] == "sex"

    state = _start(client)
    step = state["step"]
    assert step["key"] == "sex"
    assert [(option["id"], option["label"]) for option in step["options"]] == [
        ("mujer", "Femenino"),
        ("hombre", "Masculino"),
    ]
    assert [option["id"] for option in step["ui"]["absences"]] == ["unknown", "declined"]
    state = _submit(client, state, {"absence": "declined"})
    assert state["step"]["key"] == "respondent"


def test_public_configuration_serves_the_approved_protocol(engine: Engine) -> None:
    with _client(enabled=None, env="production") as public:
        state = _start(public)
        assert state["step"]["key"] == "sex"
        assert state["step"]["ui"] is not None
        state, _ = _play(public, state, {}, until="danger")
        state = _submit(public, state, {"value": True})
    assert state["result"]["version"] == V06_VERSION
    assert state["result"]["clinicalStatus"] == "approved"


@pytest.mark.parametrize(
    ("version", "clinical_status"),
    [
        ("0.6.0-draft", "pending_pediatric_review"),
        ("0.6.0", "approved"),
        ("0.6.1", "approved"),
    ],
)
def test_archived_v06_session_retains_its_report_status(
    client: TestClient, engine: Engine, version: str, clinical_status: str
) -> None:
    archived = kids_v06_artifact(version)
    with Session(engine) as db:
        state = KidsService(db, enabled=True, artifact=archived).create(
            OWNER, KidsCreateRequestDTO(age_months=84, guardian_confirmed=True, consent_given=True)
        )
    resumed = client.get(f"{URL}/{state.session_id}", headers=HEADERS)
    assert resumed.status_code == 200
    stopped = _submit(client, resumed.json(), {"value": True})["result"]
    assert stopped["version"] == version
    assert stopped["clinicalStatus"] == clinical_status
    assert stopped["contentSha256"] == archived.sha256


def test_v06_controls_are_translated() -> None:
    validate_v06_locales(ART.questions)


def test_routine_safety_follows_sleep_questions_and_precedes_the_diary(client: TestClient) -> None:
    done, asked = _play(
        client,
        _start(client),
        {"bed": True, "story": "Le cuesta dormirse.", "diary": False},
    )
    assert asked[:3] == ["sex", "respondent", "story"]
    assert asked.index("bed") < asked.index("danger") < asked.index("today") < asked.index("diary")
    assert len(asked) == len(set(asked))
    assert "preterm" not in asked
    assert done["status"] == "finished"


def test_explicit_danger_in_the_story_interrupts_without_a_provider(client: TestClient) -> None:
    story, _ = _play(client, _start(client), {}, until="story")
    check = _submit(client, story, {"value": "Tiene los labios azules."})
    assert check["stage"] == "SAFETY"
    assert check["step"]["key"] == "recheck:danger"
    assert check["result"] is None

    stopped = _submit(client, check, {"value": True})
    assert stopped["status"] == "stopped"
    assert stopped["result"]["priority"] == "U0"
    assert stopped["result"]["narrative"] is None


def test_early_negative_safety_checks_are_reused_at_the_close(client: TestClient) -> None:
    story, _ = _play(client, _start(client), {}, until="story")
    check = _submit(client, story, {"value": "Tiene los labios azules."})
    check = _submit(client, check, {"value": False})
    assert check["step"]["key"] == "recheck:today"
    cleared = _submit(client, check, {"value": False})

    done, asked = _play(client, cleared, {})
    assert not {"danger", "today", "recheck:danger", "recheck:today"} & set(asked)
    assert done["status"] == "finished"


@pytest.mark.parametrize(("concern", "interrupted"), [("si", True), ("dudoso", False)])
def test_model_can_request_confirmation_but_cannot_raise_urgency(
    client: TestClient, concern: str, interrupted: bool
) -> None:
    def complete(request: ModelRequest) -> ModelReply:
        assert request.schema_name == "kids_extraction"
        return ModelReply(json.dumps({"items": [], "safety_concern": concern}), "fixture")

    client.app.state.ai = SimpleNamespace(
        provider=SimpleNamespace(model="fixture", region="eu", complete=complete)
    )
    story, _ = _play(client, _start(client), {}, until="story")
    response = _submit(client, story, {"value": "Ahora tiene una crisis."})
    assert (response["step"]["key"] == "recheck:danger") is interrupted
    assert response["status"] == "open"
    assert response["result"] is None
