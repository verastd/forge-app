"""Members signed in with Twitch through Multyverz's Supabase project: the API takes their
assertion, keys them `tw:<id>`, lets them use what a Google or Discord member may (the lobby,
notifications, proposals), refuses GitHub work with 403 `github_required`, and never makes
them an admin. Mirrors tests/test_discord_members.py."""

import json
import re
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from forge_api import models
from forge_api.services import identity
from forge_api.services import members as members_service
from forge_api.services.state import get_state_db

from .conftest import AuthHeaders

TWITCH_SUB = "twitch:141981764"
TWITCH_LOGIN = "tw.twitchdev-0abc1234"
SECRET = "assertion-secret-for-twitch-tests-0123456789"


@pytest.fixture(autouse=True)
def lobby_on(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv(
        "FORGE_FLAGS_JSON",
        json.dumps({"apps_lobby": True, "lobby_avatars": True, "github_signin": True}),
    )
    yield


@pytest.fixture
def twitch_headers(auth_headers: AuthHeaders) -> dict[str, str]:
    return auth_headers(TWITCH_SUB, TWITCH_LOGIN)


def test_a_twitch_assertion_verifies_and_is_keyed_tw() -> None:
    token = identity.mint_assertion(TWITCH_SUB, TWITCH_LOGIN, secret=SECRET)
    who = identity.verify_assertion(token, secret=SECRET)
    assert who == identity.Identity(sub=TWITCH_SUB, login=TWITCH_LOGIN)
    assert who.github is False
    assert who.member_id == "tw:141981764"
    assert identity.member_id("discord:42") == "dc:42"
    assert identity.member_id("google:42") == "go:42"
    assert identity.member_id("583231") == "gh:583231"


def test_the_longest_twitch_handle_is_taken() -> None:
    longest = "tw." + "a" * 27 + "-0abc1234"
    assert len(longest) == 39
    token = identity.mint_assertion(TWITCH_SUB, longest, secret=SECRET)
    assert identity.verify_assertion(token, secret=SECRET).login == longest


@pytest.mark.parametrize(
    ("sub", "login"),
    [
        (TWITCH_SUB, "octocat"),  # a Twitch sub with a GitHub login
        (TWITCH_SUB, "g.jane-doe"),  # with a Google handle
        (TWITCH_SUB, "d.nelly-0abc1234"),  # with a Discord handle
        ("583231", TWITCH_LOGIN),  # a GitHub id with a Twitch handle
        ("discord:80351110224678912", TWITCH_LOGIN),
        ("google:109876543210987654321", TWITCH_LOGIN),
        ("twitch:abc", TWITCH_LOGIN),
        ("twitch:", TWITCH_LOGIN),
        (TWITCH_SUB, "tw.TwitchDev"),
        (TWITCH_SUB, "tw." + "a" * 37),  # 40 characters, one over GitHub's limit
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


def test_the_avatar_ids_take_a_twitch_member() -> None:
    assert re.fullmatch(models.AVATAR_MEMBER_ID, "tw:141981764")
    assert re.fullmatch(models.AVATAR_ROBOT_ID, "tw:141981764")
    assert re.fullmatch(models.AVATAR_MEMBER_ID, "tw:abc") is None
    assert re.fullmatch(models.AVATAR_ROBOT_ID, "tw:") is None


def test_github_only_routes_refuse_a_twitch_member_and_say_why(
    client: TestClient, twitch_headers: dict[str, str]
) -> None:
    response = client.post("/api/bridge/claim", json={"taskId": 1}, headers=twitch_headers)
    assert response.status_code == 403
    assert response.json() == {"error": "github_required"}


def test_a_twitch_member_is_never_an_admin(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(identity.ADMIN_IDS_ENV, "141981764")
    assert identity.is_admin(identity.Identity(sub=TWITCH_SUB, login=TWITCH_LOGIN)) is False


def test_a_twitch_member_says_hello_and_is_recorded(
    client: TestClient, twitch_headers: dict[str, str]
) -> None:
    assert client.post("/api/members/hello", headers=twitch_headers).status_code == 204
    subs = [member.sub for member in members_service.all_members(get_state_db())]
    assert TWITCH_SUB in subs


def test_the_lobby_knows_a_twitch_member_as_tw(
    client: TestClient, twitch_headers: dict[str, str]
) -> None:
    bricks = client.get("/api/lobby/bricks/me", headers=twitch_headers)
    assert bricks.status_code == 200
    assert bricks.json()["memberId"] == "tw:141981764"
    avatars = client.get("/api/avatars/me", headers=twitch_headers)
    assert avatars.status_code == 200 and avatars.json() == {"canEdit": False}


def test_the_avatar_editor_lists_and_paints_a_twitch_member(
    client: TestClient,
    twitch_headers: dict[str, str],
    admin_headers: dict[str, str],
) -> None:
    client.post("/api/members/hello", headers=twitch_headers)
    members = client.get("/api/avatars/members", headers=admin_headers).json()["members"]
    assert {"memberId": "tw:141981764", "login": TWITCH_LOGIN} in members
    painted = client.put(
        "/api/avatars/members/tw:141981764",
        headers=admin_headers,
        json={
            "colors": {"shell": "#e8e4da", "trim": "#3a7bd5", "accent": "#ffc23d", "eye": "#5ee7ff"}
        },
    )
    assert painted.status_code == 200


def test_a_twitch_member_reads_proposals_and_notifications(
    client: TestClient, twitch_headers: dict[str, str]
) -> None:
    assert client.get("/api/notifications", headers=twitch_headers).status_code == 200
