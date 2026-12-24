"""Creator consent, grant isolation, and reads through the same owner service as Studio."""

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

READ = "forge.creator.read"
TASKS = "forge.tasks"
TOOLS = {"creator_list_jobs", "creator_get_job_manifest", "creator_get_project_reference"}


def tool_names(client, access):
    return {tool["name"] for tool in rpc(client, access, "tools/list").json()["result"]["tools"]}


def token(client, registration, user, scope):
    key = new_pkce()
    params = authorize_params(registration, key, scope=scope)
    return exchange(client, registration, approve(client, params, user), key).json()


def test_consent_isolated_on_same_client(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    # The task resource lists only forge.tasks; a client registered for READ can still ask.
    assert client.get("/.well-known/oauth-protected-resource/mcp").json()["scopes_supported"] == [
        TASKS
    ]
    challenge = rpc(client, None, "tools/list").headers["WWW-Authenticate"]
    assert "resource_metadata=" in challenge and "scope=" not in challenge
    assert register(client)["scope"] == TASKS
    registration = register(client, scope=TASKS + " " + READ)
    assert registration["scope"] == TASKS + " " + READ
    assert registration["client_id"].startswith("fc2.")
    task = token(client, registration, user_headers, None)

    key = new_pkce()
    params = authorize_params(registration, key, scope=READ)
    assert client.post("/api/oauth/authorize/check", json=params).json()["scopes"] == [READ]
    code = approve(client, params, user_headers)
    assert exchange(client, registration, code, key, scope=TASKS).json()["error"] == "invalid_scope"
    granted = exchange(client, registration, code, key).json()
    assert granted["scope"] == READ
    # The deployed task-only revision rejects fc2 for code/refresh and rejects this bearer prefix.
    assert not granted["access_token"].startswith("forge_at_")
    assert tool_names(client, granted["access_token"]) == TOOLS
    task_tools = tool_names(client, task["access_token"])
    assert task_tools.isdisjoint(TOOLS)
    assert rpc(client, granted["access_token"], "prompts/list").json()["result"]["prompts"] == []
    assert (
        "error" in rpc(client, granted["access_token"], "tools/call", {"name": "claim_task"}).json()
    )
    assert (
        "error"
        in rpc(client, task["access_token"], "tools/call", {"name": "creator_list_jobs"}).json()
    )

    form = {"grant_type": "refresh_token", "client_id": registration["client_id"]}
    # A task grant ignores a refresh's scope: the tokens keep the stored grant's forge.tasks.
    unwidened = client.post(
        "/oauth/token", data={**form, "refresh_token": task["refresh_token"], "scope": READ}
    ).json()
    assert unwidened["scope"] == TASKS
    assert tool_names(client, unwidened["access_token"]).isdisjoint(TOOLS)
    assert (
        client.post(
            "/oauth/token",
            data={
                **form,
                "refresh_token": granted["refresh_token"],
                "resource": "https://other.example/mcp",
            },
        ).json()["error"]
        == "invalid_target"
    )
    rotated = refresh(client, registration, granted["refresh_token"]).json()
    assert rotated["scope"] == READ and tool_names(client, rotated["access_token"]) == TOOLS

    both = authorize_params(registration, key, scope=READ + " " + TASKS)
    assert client.post("/api/oauth/authorize/check", json=both).json()["scopes"] == [TASKS, READ]
    combined = exchange(client, registration, approve(client, both, user_headers), key).json()
    assert combined["scope"] == TASKS + " " + READ
    assert tool_names(client, combined["access_token"]) == task_tools | TOOLS
    agents = client.get("/api/oauth/grants", headers=user_headers).json()["agents"]
    assert {tuple(a["scopes"]) for a in agents} == {(TASKS,), (READ,), (TASKS, READ)}
    grant = next(a for a in agents if a["scopes"] == [READ])
    assert (
        client.delete("/api/oauth/grants/" + grant["id"], headers=user_headers).status_code == 200
    )
    assert rpc(client, rotated["access_token"], "tools/list").status_code == 401
    assert rpc(client, task["access_token"], "tools/list").status_code == 200


def test_flag_and_registration_ceiling(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=False)
    legacy = register(client)
    assert legacy["client_id"].startswith("fc1.")
    use_connector(monkeypatch, creator_studio=True)
    key = new_pkce()
    legacy_request = authorize_params(legacy, key, scope=READ)
    # A client registered without a creator scope only ever gets forge.tasks.
    legacy_code = approve(client, legacy_request, user_headers)
    assert exchange(client, legacy, legacy_code, key, scope=READ).json()["scope"] == TASKS
    registration = register(client, scope=READ)
    default = authorize_params(registration, key, scope=None)
    assert (
        client.post("/api/oauth/authorize/check", json=default).json()["error"] == "invalid_scope"
    )
    params = authorize_params(registration, key, scope=READ)
    code = approve(client, params, user_headers)
    tokens = exchange(client, registration, code, key).json()
    later = approve(client, params, user_headers)
    use_connector(monkeypatch, creator_studio=False)
    assert client.post("/api/oauth/authorize/check", json=params).json()["error"] == "invalid_scope"
    assert exchange(client, registration, later, key).json()["error"] == "invalid_scope"
    assert refresh(client, registration, tokens["refresh_token"]).json()["error"] == "invalid_scope"
    assert rpc(client, tokens["access_token"], "tools/list").status_code == 401
    assert client.get("/.well-known/oauth-authorization-server").json()["scopes_supported"] == [
        TASKS
    ]
