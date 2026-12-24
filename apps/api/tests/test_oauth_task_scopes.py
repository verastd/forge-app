"""Task connectors keep their pre-Studio scope handling: whatever scope Claude, Codex or
Cursor sends (nothing, OIDC words, offline_access, creator scopes) is dropped to
forge.tasks on consent, and the code exchange and refresh don't have to repeat it. Creator
grants stay strict, apart from the OIDC and offline_access words clients add."""

import pytest

from forge_api.services import oauth as oauth_service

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
SUBMIT = "forge.creator.submit"
CLIENT_SCOPES = ["", "openid profile", "forge.tasks offline_access"]


@pytest.fixture(params=[False, True], ids=["studio-off", "studio-on"])
def studio(request, monkeypatch):
    use_connector(monkeypatch, creator_studio=request.param)
    return request.param


def tool_names(client, access):
    return {tool["name"] for tool in rpc(client, access, "tools/list").json()["result"]["tools"]}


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


def test_plain_client_asking_for_a_creator_scope_gets_tasks(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    registration = register(client)
    pkce = new_pkce()
    params = authorize_params(registration, pkce, scope=f"{TASKS} {READ}")
    assert client.post("/api/oauth/authorize/check", json=params).json()["scopes"] == [TASKS]
    code = approve(client, params, user_headers)
    widened = exchange(client, registration, code, pkce, scope=READ)
    assert widened.status_code == 200, widened.text
    tokens = widened.json()
    assert tokens["scope"] == TASKS
    assert tokens["access_token"].startswith("forge_at_")
    rotated = refresh_with_scope(client, registration, tokens["refresh_token"], f"{TASKS} {READ}")
    assert rotated.status_code == 200, rotated.text
    assert rotated.json()["scope"] == TASKS
    assert rotated.json()["access_token"].startswith("forge_at_")
    assert "creator_list_jobs" not in tool_names(client, rotated.json()["access_token"])


@pytest.mark.parametrize("submit", [False, True], ids=["read", "submit"])
def test_plain_client_sending_the_advertised_scopes_gets_tasks(
    client, user_headers, monkeypatch, submit
):
    use_connector(monkeypatch, creator_studio=True)
    if submit:
        monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    for path in (
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
    ):
        assert client.get(path).json()["scopes_supported"] == [TASKS]
    # A client that lists every scope FORGE can grant, as older metadata did.
    advertised = " ".join(oauth_service.supported_scopes())
    assert READ in advertised
    for scope in (advertised, f"{advertised} offline_access"):
        registration = register(client)
        pkce = new_pkce()
        params = authorize_params(registration, pkce, scope=scope)
        check = client.post("/api/oauth/authorize/check", json=params)
        assert check.status_code == 200, check.text
        assert check.json()["scopes"] == [TASKS]
        code = approve(client, params, user_headers)
        exchanged = exchange(client, registration, code, pkce, scope=scope)
        assert exchanged.status_code == 200, exchanged.text
        assert exchanged.json()["scope"] == TASKS
        rotated = refresh_with_scope(client, registration, exchanged.json()["refresh_token"], scope)
        assert rotated.status_code == 200, rotated.text
        assert rotated.json()["scope"] == TASKS
        assert rpc(client, rotated.json()["access_token"], "tools/list").status_code == 200


def test_creator_client_adding_offline_access_gets_its_creator_scopes(
    client, user_headers, monkeypatch
):
    use_connector(monkeypatch, creator_studio=True)
    registration = register(client, scope=f"{TASKS} {READ}")
    for scope, granted in (
        (f"{TASKS} {READ} offline_access", f"{TASKS} {READ}"),
        (f"openid {READ} profile email", READ),
        ("openid profile", TASKS),
    ):
        pkce = new_pkce()
        params = authorize_params(registration, pkce, scope=scope)
        check = client.post("/api/oauth/authorize/check", json=params)
        assert check.status_code == 200, check.text
        assert " ".join(check.json()["scopes"]) == granted
        code = approve(client, params, user_headers)
        exchanged = exchange(client, registration, code, pkce, scope=scope)
        assert exchanged.status_code == 200, exchanged.text
        assert exchanged.json()["scope"] == granted
        rotated = refresh_with_scope(client, registration, exchanged.json()["refresh_token"], scope)
        assert rotated.status_code == 200, rotated.text
        assert rotated.json()["scope"] == granted


def test_creator_grant_still_rejects_a_mismatched_scope(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    registration = register(client, scope=f"{TASKS} {READ}")
    pkce = new_pkce()
    params = authorize_params(registration, pkce, scope=READ)
    for scope in ("", SUBMIT, f"{READ} {SUBMIT} offline_access", f"{READ} forge.other"):
        mismatched = authorize_params(registration, new_pkce(), scope=scope)
        denied = client.post("/api/oauth/authorize/check", json=mismatched)
        assert denied.status_code == 400 and denied.json()["error"] == "invalid_scope"

    code = approve(client, params, user_headers)
    wrong = exchange(client, registration, code, pkce, scope=f"{TASKS} {READ} offline_access")
    assert wrong.status_code == 400 and wrong.json()["error"] == "invalid_scope"

    pkce = new_pkce()
    code = approve(client, authorize_params(registration, pkce, scope=READ), user_headers)
    granted = exchange(client, registration, code, pkce, scope=READ)
    assert granted.status_code == 200, granted.text
    tokens = granted.json()
    assert tokens["scope"] == READ
    mismatched_scopes = ("forge.tasks offline_access", TASKS, f"{TASKS} {READ}", SUBMIT)
    for scope in (*mismatched_scopes, f"{READ} {SUBMIT}"):
        refused = refresh_with_scope(client, registration, tokens["refresh_token"], scope)
        assert refused.status_code == 400 and refused.json()["error"] == "invalid_scope"
    # An empty scope field, or one with only OIDC words, reads as no scope: the grant stays.
    kept = refresh_with_scope(client, registration, tokens["refresh_token"], "openid profile")
    assert kept.status_code == 200, kept.text
    assert kept.json()["scope"] == READ
    kept = refresh_with_scope(client, registration, kept.json()["refresh_token"], READ)
    assert kept.status_code == 200, kept.text
    assert kept.json()["scope"] == READ
