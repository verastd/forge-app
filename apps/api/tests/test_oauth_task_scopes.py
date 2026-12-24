"""Task connectors keep their pre-Studio scope handling: whatever scope Claude, Codex or
Cursor sends (nothing, OIDC words, offline_access) is dropped to forge.tasks on consent,
and the code exchange and refresh don't have to repeat it. Creator grants stay strict."""

import pytest

from .oauth_helpers import (
    approve,
    authorize_params,
    exchange,
    new_pkce,
    refresh,
    register,
    rpc,
    use_connector,
)

TASKS = "forge.tasks"
READ = "forge.creator.read"
CLIENT_SCOPES = ["", "openid profile", "forge.tasks offline_access"]


@pytest.fixture(params=[False, True], ids=["studio-off", "studio-on"])
def studio(request, monkeypatch):
    use_connector(monkeypatch, creator_studio=request.param)
    return request.param


def refresh_with_scope(client, registration, refresh_token, scope):
    form = {
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
        "client_id": registration["client_id"],
        "scope": scope,
    }
    return client.post("/oauth/token", data=form)


@pytest.mark.parametrize("scope", CLIENT_SCOPES)
def test_plain_client_authorize_grants_tasks_for_any_scope(client, user_headers, studio, scope):
    registration = register(client)
    assert registration["scope"] == TASKS
    params = authorize_params(registration, new_pkce(), scope=scope)
    check = client.post("/api/oauth/authorize/check", json=params)
    assert check.status_code == 200, check.text
    assert check.json()["scopes"] == [TASKS]
    approve(client, params, user_headers)


@pytest.mark.parametrize("scope", CLIENT_SCOPES)
def test_plain_client_exchange_and_refresh_ignore_scope(client, user_headers, studio, scope):
    registration = register(client)
    pkce = new_pkce()
    code = approve(client, authorize_params(registration, pkce, scope=scope), user_headers)
    exchanged = exchange(client, registration, code, pkce, scope=scope)
    assert exchanged.status_code == 200, exchanged.text
    tokens = exchanged.json()
    assert tokens["scope"] == TASKS
    assert tokens["access_token"].startswith("forge_at_")
    assert rpc(client, tokens["access_token"], "tools/list").status_code == 200

    rotated = refresh_with_scope(client, registration, tokens["refresh_token"], scope)
    assert rotated.status_code == 200, rotated.text
    assert rotated.json()["scope"] == TASKS
    again = refresh(client, registration, rotated.json()["refresh_token"])
    assert again.status_code == 200, again.text
    assert again.json()["scope"] == TASKS


def test_plain_client_without_any_scope_parameter(client, user_headers, studio):
    registration = register(client)
    pkce = new_pkce()
    params = authorize_params(registration, pkce)
    del params["scope"]
    code = approve(client, params, user_headers)
    tokens = exchange(client, registration, code, pkce).json()
    assert tokens["scope"] == TASKS


def test_plain_client_cannot_ask_for_a_creator_scope(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    registration = register(client)
    params = authorize_params(registration, new_pkce(), scope=f"{TASKS} {READ}")
    denied = client.post("/api/oauth/authorize/approve", json=params, headers=user_headers)
    assert denied.status_code == 400 and denied.json()["error"] == "invalid_scope"

    pkce = new_pkce()
    code = approve(client, authorize_params(registration, pkce, scope=TASKS), user_headers)
    widened = exchange(client, registration, code, pkce, scope=READ)
    assert widened.status_code == 400 and widened.json()["error"] == "invalid_scope"


def test_creator_grant_still_rejects_a_mismatched_scope(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    registration = register(client, scope=f"{TASKS} {READ}")
    pkce = new_pkce()
    params = authorize_params(registration, pkce, scope=READ)
    for scope in CLIENT_SCOPES:
        mismatched = authorize_params(registration, new_pkce(), scope=scope)
        denied = client.post("/api/oauth/authorize/check", json=mismatched)
        assert denied.status_code == 400 and denied.json()["error"] == "invalid_scope"

    code = approve(client, params, user_headers)
    wrong = exchange(client, registration, code, pkce, scope=f"{READ} offline_access")
    assert wrong.status_code == 400 and wrong.json()["error"] == "invalid_scope"

    pkce = new_pkce()
    code = approve(client, authorize_params(registration, pkce, scope=READ), user_headers)
    granted = exchange(client, registration, code, pkce, scope=READ)
    assert granted.status_code == 200, granted.text
    tokens = granted.json()
    assert tokens["scope"] == READ
    # An empty scope field reads as no scope at all, which keeps the grant.
    for scope in ("openid profile", "forge.tasks offline_access", TASKS):
        refused = refresh_with_scope(client, registration, tokens["refresh_token"], scope)
        assert refused.status_code == 400 and refused.json()["error"] == "invalid_scope"
    kept = refresh_with_scope(client, registration, tokens["refresh_token"], READ)
    assert kept.status_code == 200, kept.text
    assert kept.json()["scope"] == READ
