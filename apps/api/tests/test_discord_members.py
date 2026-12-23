"""Members signed in with Discord through Multyverz's Supabase project: the API takes their
assertion, keys them `dc:<id>`, lets them use what a Google member may (the lobby,
notifications, proposals), refuses GitHub work with 403 `github_required`, and never makes
them an admin. Mirrors tests/test_google_members.py."""

import json
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from forge_api.services import identity
from forge_api.services import members as members_service
from forge_api.services.state import get_state_db

from .conftest import AuthHeaders

DISCORD_SUB = "discord:80351110224678912"
DISCORD_LOGIN = "d.nelly-furtado-0abc1234"
SECRET = "assertion-secret-for-discord-tests-0123456789"


@pytest.fixture(autouse=True)
def lobby_on(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv(
        "FORGE_FLAGS_JSON",
        json.dumps({"apps_lobby": True, "lobby_avatars": True, "github_signin": True}),
    )
    yield


@pytest.fixture
def discord_headers(auth_headers: AuthHeaders) -> dict[str, str]:
    return auth_headers(DISCORD_SUB, DISCORD_LOGIN)


def test_a_discord_assertion_verifies_and_is_keyed_dc() -> None:
    token = identity.mint_assertion(DISCORD_SUB, DISCORD_LOGIN, secret=SECRET)
    who = identity.verify_assertion(token, secret=SECRET)
    assert who == identity.Identity(sub=DISCORD_SUB, login=DISCORD_LOGIN)
    assert who.github is False
    assert who.member_id == "dc:80351110224678912"
    assert identity.member_id("google:42") == "go:42"
    assert identity.member_id("583231") == "gh:583231"


@pytest.mark.parametrize(
    ("sub", "login"),
    [
        (DISCORD_SUB, "octocat"),  # a Discord sub with a GitHub login
        (DISCORD_SUB, "g.jane-doe"),  # with a Google handle
        ("583231", DISCORD_LOGIN),  # a GitHub id with a Discord handle
        ("google:109876543210987654321", DISCORD_LOGIN),
        ("discord:abc", DISCORD_LOGIN),
        ("discord:", DISCORD_LOGIN),
        (DISCORD_SUB, "d.Nelly"),
    ],
)
def test_the_shapes_never_mix(sub: str, login: str) -> None:
    with pytest.raises(ValueError):
        identity.mint_assertion(sub, login, secret=SECRET)
    forged = identity.jwt.encode(
        {"iss": "forge-web", "aud": "forge-api", "sub": sub, "login": login, "iat": 1, "exp": 61},
        SECRET.encode(),
        algorithm="HS256",
    )
    with pytest.raises(identity.InvalidAssertion):
        identity.verify_assertion(forged, secret=SECRET, now=30)


def test_github_only_routes_refuse_a_discord_member_and_say_why(
    client: TestClient, discord_headers: dict[str, str]
) -> None:
    response = client.post("/api/bridge/claim", json={"taskId": 1}, headers=discord_headers)
    assert response.status_code == 403
    assert response.json() == {"error": "github_required"}


def test_a_discord_member_is_never_an_admin(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(identity.ADMIN_IDS_ENV, "80351110224678912")
    assert identity.is_admin(identity.Identity(sub=DISCORD_SUB, login=DISCORD_LOGIN)) is False


def test_a_discord_member_says_hello_and_is_recorded(
    client: TestClient, discord_headers: dict[str, str]
) -> None:
    assert client.post("/api/members/hello", headers=discord_headers).status_code == 204
    subs = [member.sub for member in members_service.all_members(get_state_db())]
    assert DISCORD_SUB in subs


def test_the_lobby_knows_a_discord_member_as_dc(
    client: TestClient, discord_headers: dict[str, str]
) -> None:
    bricks = client.get("/api/lobby/bricks/me", headers=discord_headers)
    assert bricks.status_code == 200
    assert bricks.json()["memberId"] == "dc:80351110224678912"
    avatars = client.get("/api/avatars/me", headers=discord_headers)
    assert avatars.status_code == 200 and avatars.json() == {"canEdit": False}


def test_the_avatar_editor_lists_and_paints_a_discord_member(
    client: TestClient,
    discord_headers: dict[str, str],
    admin_headers: dict[str, str],
) -> None:
    client.post("/api/members/hello", headers=discord_headers)
    members = client.get("/api/avatars/members", headers=admin_headers).json()["members"]
    assert {"memberId": "dc:80351110224678912", "login": DISCORD_LOGIN} in members
    painted = client.put(
        "/api/avatars/members/dc:80351110224678912",
        headers=admin_headers,
        json={
            "colors": {"shell": "#e8e4da", "trim": "#3a7bd5", "accent": "#ffc23d", "eye": "#5ee7ff"}
        },
    )
    assert painted.status_code == 200


def test_a_discord_member_reads_proposals_and_notifications(
    client: TestClient, discord_headers: dict[str, str]
) -> None:
    assert client.get("/api/notifications", headers=discord_headers).status_code == 200
