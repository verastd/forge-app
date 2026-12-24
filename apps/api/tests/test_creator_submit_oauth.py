"""Submit consent crosses the real OAuth and MCP entry points with isolated test state."""

import pytest

from .oauth_helpers import (
    CLAUDE_CALLBACK,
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
SUBMIT_TOOLS = {
    "creator_get_submission_status",
    "creator_read_source_file",
    "creator_submit_source_file",
    "creator_finalize_submission",
    "creator_begin_submission",
}


def mint(client, registration, headers, scope):
    pkce = new_pkce()
    params = authorize_params(registration, pkce, scope=scope)
    code = approve(client, params, headers)
    response = exchange(client, registration, code, pkce)
    assert response.status_code == 200
    return response.json()


def tools_for(client, token):
    response = rpc(client, token, "tools/list")
    assert response.status_code == 200
    return {tool["name"] for tool in response.json()["result"]["tools"]}


def test_submit_requires_its_own_registration_and_consent(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    discovery = client.get("/.well-known/oauth-protected-resource/mcp").json()
    assert discovery["scopes_supported"] == [TASKS]
    plain = authorize_params(register(client), new_pkce(), scope=SUBMIT)
    assert client.post("/api/oauth/authorize/check", json=plain).json()["scopes"] == [TASKS]
    higher = authorize_params(register(client, scope=READ), new_pkce(), scope=SUBMIT)
    denied = client.post("/api/oauth/authorize/approve", json=higher, headers=user_headers)
    assert denied.status_code == 400 and denied.json()["error"] == "invalid_scope"

    all_scopes = f"{TASKS} {READ} {SUBMIT}"
    registered = register(client, scope=all_scopes)
    assert registered["scope"] == all_scopes
    params = authorize_params(registered, new_pkce(), scope=SUBMIT)
    assert client.post("/api/oauth/authorize/check", json=params).json()["scopes"] == [SUBMIT]
    submit = mint(client, registered, user_headers, SUBMIT)
    assert submit["scope"] == SUBMIT
    assert tools_for(client, submit["access_token"]) == SUBMIT_TOOLS
    for name in ("creator_get_job_manifest", "whoami"):
        call = rpc(client, submit["access_token"], "tools/call", {"name": name})
        assert call.json()["error"]["code"] == -32602

    for scope in (READ, TASKS):
        narrower = mint(client, registered, user_headers, scope)
        assert tools_for(client, narrower["access_token"]).isdisjoint(SUBMIT_TOOLS)
        for name in SUBMIT_TOOLS:
            call = rpc(client, narrower["access_token"], "tools/call", {"name": name})
            assert call.json()["error"]["code"] == -32602
        widened = client.post(
            "/oauth/token",
            data={
                "grant_type": "refresh_token",
                "client_id": registered["client_id"],
                "refresh_token": narrower["refresh_token"],
                "scope": all_scopes,
            },
        )
        if scope == READ:
            # A creator grant refuses a refresh that asks for more.
            assert widened.status_code == 400 and widened.json()["error"] == "invalid_scope"
            assert refresh(client, registered, narrower["refresh_token"]).json()["scope"] == scope
        else:
            # A task grant ignores the request: its tokens keep the stored forge.tasks.
            assert widened.status_code == 200 and widened.json()["scope"] == TASKS
            assert tools_for(client, widened.json()["access_token"]).isdisjoint(SUBMIT_TOOLS)

    grant_list = client.get("/api/oauth/grants", headers=user_headers).json()["agents"]
    grant = next(item for item in grant_list if item["scopes"] == [SUBMIT])
    rotated = refresh(client, registered, submit["refresh_token"]).json()
    assert rotated["scope"] == SUBMIT
    assert (
        client.delete("/api/oauth/grants/" + grant["id"], headers=user_headers).status_code == 200
    )
    assert rpc(client, rotated["access_token"], "tools/list").status_code == 401
    assert refresh(client, registered, rotated["refresh_token"]).json()["error"] == "invalid_grant"


@pytest.mark.parametrize(("studio", "submit_enabled"), [(True, "0"), (False, "1")])
def test_disabling_either_gate_stops_existing_and_new_submit_grants(
    client, user_headers, monkeypatch, studio, submit_enabled
):
    use_connector(monkeypatch, creator_studio=True)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    registered = register(client, scope=SUBMIT)
    token = mint(client, registered, user_headers, SUBMIT)
    verifier = new_pkce()
    pending = authorize_params(registered, verifier, scope=SUBMIT)
    approved_code = approve(client, pending, user_headers)

    use_connector(monkeypatch, creator_studio=studio)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", submit_enabled)
    meta = client.get("/.well-known/oauth-authorization-server").json()
    assert SUBMIT not in meta["scopes_supported"]
    new_client = client.post(
        "/oauth/register", json={"redirect_uris": [CLAUDE_CALLBACK], "scope": SUBMIT}
    )
    assert new_client.status_code == 400 and new_client.json()["error"] == "invalid_client_metadata"
    assert (
        client.post("/api/oauth/authorize/check", json=pending).json()["error"] == "invalid_scope"
    )
    assert exchange(client, registered, approved_code, verifier).json()["error"] == "invalid_scope"
    assert refresh(client, registered, token["refresh_token"]).json()["error"] == "invalid_scope"
    assert rpc(client, token["access_token"], "tools/list").status_code == 401
