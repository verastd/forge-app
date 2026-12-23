"""Test personas (FORGE_TEST_PERSONAS=1, staging only): made-up members who can move,
second and consent so a rehearsal needs nobody's real account. Off unless switched on; never
a GitHub account, so never an admin and never a contributor."""

import pytest
from fastapi.testclient import TestClient

from forge_api.services import identity

from .conftest import AuthHeaders, FakeClock
from .proposal_helpers import Floor, make_floor

ADA = identity.Identity("persona:ada", "t.ada")
BEN = identity.Identity("persona:ben", "t.ben")
CLEO = identity.Identity("persona:cleo", "t.cleo")
SECRET = "assertion-secret-for-persona-tests-0123456789"


@pytest.fixture
def personas_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(identity.TEST_PERSONAS_ENV, "1")


@pytest.fixture
def floor(
    client: TestClient,
    clock: FakeClock,
    auth_headers: AuthHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> Floor:
    return make_floor(client, clock, auth_headers, monkeypatch)


def test_off_unless_exactly_1(monkeypatch: pytest.MonkeyPatch) -> None:
    assert identity.personas_on({}) is False
    assert identity.personas_on({identity.TEST_PERSONAS_ENV: "true"}) is False
    assert identity.personas_on({identity.TEST_PERSONAS_ENV: "1"}) is True
    monkeypatch.delenv(identity.TEST_PERSONAS_ENV, raising=False)
    with pytest.raises(ValueError):
        identity.mint_assertion(ADA.sub, ADA.login, secret=SECRET)


def test_an_assertion_minted_while_on_is_refused_once_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(identity.TEST_PERSONAS_ENV, "1")
    token = identity.mint_assertion(ADA.sub, ADA.login, secret=SECRET)
    assert identity.verify_assertion(token, secret=SECRET) == ADA
    monkeypatch.delenv(identity.TEST_PERSONAS_ENV)
    with pytest.raises(identity.InvalidAssertion):
        identity.verify_assertion(token, secret=SECRET)


@pytest.mark.usefixtures("personas_on")
@pytest.mark.parametrize(
    ("sub", "login"),
    [
        ("persona:ada", "t.ben"),  # another persona's handle
        ("persona:eve", "t.eve"),  # not on the list
        ("persona:ada", "octocat"),
        ("583231", "t.ada"),
        ("persona:ADA", "t.ADA"),
    ],
)
def test_a_persona_pair_never_mixes(sub: str, login: str) -> None:
    with pytest.raises(ValueError):
        identity.mint_assertion(sub, login, secret=SECRET)


@pytest.mark.usefixtures("personas_on")
def test_a_persona_is_never_github_or_an_admin(monkeypatch: pytest.MonkeyPatch) -> None:
    assert ADA.github is False
    assert ADA.member_id == "ts:ada"
    monkeypatch.setenv(identity.ADMIN_IDS_ENV, "ada,persona:ada")
    assert identity.is_admin(ADA) is False


@pytest.mark.usefixtures("personas_on")
def test_personas_move_second_and_pass_a_proposal(floor: Floor) -> None:
    floor.hello(ADA, BEN, CLEO)
    proposal_id = floor.moved(ADA)
    assert floor.second(proposal_id, BEN).status_code == 200
    for persona in (BEN, CLEO):
        response = floor.consent(proposal_id, persona)
        assert response.status_code == 200, response.text
    assert floor.state(proposal_id) == "passed"


@pytest.mark.usefixtures("personas_on")
def test_a_persona_cannot_claim_a_task(floor: Floor, auth_headers: AuthHeaders) -> None:
    response = floor.client.post(
        "/api/bridge/claim", json={"taskId": 1}, headers=auth_headers(ADA.sub, ADA.login)
    )
    assert response.status_code == 403
    assert response.json() == {"error": "github_required"}


def test_with_personas_off_the_api_refuses_them(
    floor: Floor, monkeypatch: pytest.MonkeyPatch, assertion_secret: str
) -> None:
    monkeypatch.setenv(identity.TEST_PERSONAS_ENV, "1")
    token = identity.mint_assertion(ADA.sub, ADA.login, secret=assertion_secret)
    assert floor.client.get(
        "/api/proposals/me", headers={"Authorization": f"Bearer {token}"}
    ).status_code == 200
    monkeypatch.delenv(identity.TEST_PERSONAS_ENV)
    response = floor.client.get("/api/proposals/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401
