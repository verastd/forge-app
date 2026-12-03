"""Exercise the dedicated Studio application as a separate OAuth resource server."""

import hashlib
import hmac
import json

from fastapi.testclient import TestClient

from forge_api.services import studio, studio_host
from forge_api.services.identity import mint_assertion
from forge_api.services.state import get_state_db
from forge_api.studio_staging import app

from .conftest import USER_LOGIN, USER_SUB
from .oauth_helpers import CLAUDE_CALLBACK, authorize_params, new_pkce, query_of
from .test_studio import job, observed, proof, setup  # noqa: F401


def test_job_scoped_native_flow(setup, assertion_secret, monkeypatch):  # noqa: F811
    owner, second = setup
    client = TestClient(app)
    monkeypatch.setenv("FORGE_FLAGS_JSON", '{"creator_studio":true,"github_signin":true}')
    origin = "https://connector.example"
    web = "https://studio.example"
    monkeypatch.setenv("FORGE_STUDIO_CREATOR_ORIGIN", origin)
    monkeypatch.setenv("FORGE_STUDIO_WEB_ORIGIN", web)
    monkeypatch.setenv("FORGE_STUDIO_CREATOR_OAUTH_SECRET", "test-job-connector-v1-" * 3)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    route = job(client, owner)
    job_id = route.split("/")[-1]
    lane = "/creator/" + job_id
    resource = origin + lane + "/mcp"
    assert (
        client.get("/.well-known/oauth-authorization-server" + lane).json()[
            "authorization_endpoint"
        ]
        == web + "/studio/claude/" + job_id + "/authorize"
    )
    rpc_url = lane + "/mcp"
    challenge = client.post(rpc_url, json={})
    assert challenge.status_code == 401
    assert (
        origin + "/.well-known/oauth-protected-resource" + rpc_url
        in challenge.headers["www-authenticate"]
    )
    assert (
        client.get("/.well-known/oauth-protected-resource" + rpc_url).json()["resource"] == resource
    )
    registration = client.post(
        lane + "/oauth/register",
        json={"redirect_uris": [CLAUDE_CALLBACK], "token_endpoint_auth_method": "none"},
    ).json()
    assert registration["scope"] == "forge.creator.read forge.creator.submit"
    pkce = new_pkce()
    params = authorize_params(registration, pkce, resource=resource)
    del params["scope"]

    def consent(action, body, sub=USER_SUB):
        path = lane + "/consent/" + action
        raw = json.dumps(body).encode()
        derived = hmac.new(
            assertion_secret.encode(),
            b"studio-consent-v1\n" + path.encode() + b"\n" + raw,
            hashlib.sha256,
        ).hexdigest()
        token = mint_assertion(
            sub, USER_LOGIN if sub == USER_SUB else "second-account", secret=derived
        )
        return client.post(
            path,
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
            content=raw,
        )

    assert client.post(lane + "/consent/approve", json=params, headers=owner).status_code == 401
    assert consent("approve", params, "1072").status_code == 404
    assert consent("check", params).json()["scopes"] == [
        "forge.creator.read",
        "forge.creator.submit",
    ]
    decision = consent("approve", params)
    assert decision.status_code == 200, decision.text
    token_url = lane + "/oauth/token"
    form = {
        "client_id": registration["client_id"],
        "redirect_uri": CLAUDE_CALLBACK,
        "code_verifier": pkce.verifier,
        "resource": resource,
        "grant_type": "authorization_code",
        "code": query_of(decision.json()["redirectTo"])["code"],
    }
    assert client.post(token_url, data={**form, "resource": origin + "/mcp"}).status_code == 400
    tokens = client.post(token_url, data=form).json()
    rotate = {
        "client_id": registration["client_id"],
        "grant_type": "refresh_token",
        "refresh_token": tokens["refresh_token"],
    }
    tokens = client.post(token_url, data=rotate).json()
    headers = {"Authorization": "Bearer " + tokens["access_token"]}

    def call(name, args):
        body = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "creator_" + name, "arguments": args},
        }
        return client.post(rpc_url, json=body, headers=headers).json()["result"]

    locator = {"jobId": job_id}
    assert call("list_jobs", {})["structuredContent"]["jobIds"] == [job_id]
    assert call("get_job_manifest", {"jobId": "b" * 32})["isError"]
    status = call("get_submission_status", locator)["structuredContent"]
    target = status["files"][0]
    read = {**observed(status), "path": target["path"], "expectedDigest": target["digest"]}
    source = call("read_source_file", read)["structuredContent"]["text"]
    edit = {**read, "text": source + "\r\n", "idempotencyKey": "edit-1"}
    accepted = call("submit_source_file", edit)
    assert not accepted["isError"] and call("submit_source_file", edit) == accepted
    assert call("finalize_submission", {**observed(status), "idempotencyKey": "stale"})["isError"]
    updated = call("get_submission_status", locator)["structuredContent"]
    finalize = {**observed(updated), "idempotencyKey": "seal-1"}
    receipt = call("finalize_submission", finalize)["structuredContent"]
    assert call("finalize_submission", finalize)["structuredContent"] == receipt
    status = call("get_submission_status", locator)["structuredContent"]
    assert status["signedReceipt"] == receipt
    assert status["statusUrl"] == web + "/studio/receipts/" + job_id + "/" + status["submissionId"]
    url = route + "?submissionId=" + status["submissionId"]
    assert client.get(url, headers=owner).json()["signedReceipt"] == receipt
    assert client.get(url, headers=second).status_code == 404
    assert client.post("/creator/" + "b" * 32 + "/mcp", headers=headers, json={}).status_code == 401
    with monkeypatch.context() as changed_title:
        changed_title.setattr(
            studio_host, "call", lambda path, body: proof(body["operation"], ownerEpoch="new-owner")
        )
        assert call("get_submission_status", locator)["isError"]
        assert consent("approve", params).status_code == 403
    assert consent("grants", {}, "1072").json()["agents"] == []
    grant = consent("grants", {}).json()["agents"][0]["id"]
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "0")
    assert consent("disconnect/" + grant, {}).json()["agents"] == []
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    assert client.post(rpc_url, headers=headers, json={}).status_code == 401
    assert (
        client.post(
            token_url, data={**rotate, "refresh_token": tokens["refresh_token"]}
        ).status_code
        == 400
    )

    # The validation worker has finished before the owner reconnects the installed client.
    db = get_state_db()
    data = studio.load(db, job_id)
    data["validation"] = {"status": "passed", "artifactDigest": "sha256:" + "b" * 64}
    data["job"]["state"] = "preview_requested"
    studio.save(db, data)
    key = new_pkce()
    reconnect = authorize_params(registration, key, resource=resource)
    del reconnect["scope"]
    decision = consent("approve", reconnect)
    assert decision.status_code == 200
    code = query_of(decision.json()["redirectTo"])["code"]
    fresh = client.post(token_url, data={**form, "code_verifier": key.verifier, "code": code})
    assert fresh.status_code == 200
    assert client.post(rpc_url, headers=headers, json={}).status_code == 401
    headers = {"Authorization": "Bearer " + fresh.json()["access_token"]}
    grants = consent("grants", {}).json()["agents"]
    assert len(grants) == 1 and grants[0]["id"] != grant
    reconnected = call("get_submission_status", locator)["structuredContent"]
    assert reconnected["signedReceipt"] == receipt
    assert reconnected["validation"]["status"] == "passed"
    refused = call("submit_source_file", {**edit, "idempotencyKey": "after-reconnect"})
    assert refused["isError"] and "submission_sealed" in refused["content"][0]["text"]
