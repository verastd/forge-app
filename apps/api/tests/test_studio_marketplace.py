"""Exercise the signed-member BFF path with an exact signed game and a private intake."""

from uuid import uuid4

import httpx
import pytest

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services import studio_validation as validator
from forge_api.services.state import get_state_db
from forge_api.services.studio_contract import fail, signed
from forge_api.services.studio_marketplace import CALLBACK

from .studio_game_helpers import install_game
from .test_studio import finalize_body, job, proof, setup, worker_evidence  # noqa: F401


@pytest.fixture
def game(client, setup, tmp_path, monkeypatch):  # noqa: F811
    owner, other = setup
    install_game(monkeypatch, tmp_path)
    route = job(client, owner, project_type="signal-run")
    data = client.get(route, headers=owner).json()
    data["signedReceipt"] = client.post(
        route + "/finalize", headers=owner, json=finalize_body(data)
    ).json()
    result, sign = worker_evidence(data, "signal-run", monkeypatch)
    envelope = sign(result)
    monkeypatch.setenv("FORGE_VALIDATOR_ORIGIN", "https://validator.example")
    monkeypatch.setattr(host, "post_json", lambda *args: envelope)
    validator.tick()
    monkeypatch.setenv("FORGE_STUDIO_HOST_ORIGIN", "https://host.example")
    target = {
        "submissionId": result["submissionId"],
        "artifactDigest": result["candidate"]["artifactDigest"],
    }
    server = {"state": "played", "draft": None, "calls": []}

    def callback(path, request):
        if path.endswith("/recheck"):
            return proof(request["operation"])
        if path.endswith("/release-state"):
            return {
                **target,
                "jobId": result["jobId"],
                "propertyRef": "property-test",
                "ownerEpoch": "epoch-7",
                "state": server["state"],
                "revision": 4,
                "marketplaceDraftAvailable": server.get("available", True),
                "receiptId": None,
                "parcelUrl": "https://host.example/?forgeParcel=7247028",
            }
        assert path == CALLBACK
        assert request["publisherRef"] == result["submittedBy"]
        assert request["projectId"] == result["projectId"] and request["jobId"] == result["jobId"]
        assert request["resultDigest"] == envelope["resultDigest"] and request["schemaVersion"] == 1
        assert request["expectedEpoch"] == "epoch-7" and request["subjectRef"] == "subject-owner"
        server["calls"].append(request)
        if request["action"] == "read" and not server["draft"]:
            raise fail(404, "marketplace_draft_missing")
        if server["draft"] is None:
            server["draft"] = {
                **{
                    k: request[k]
                    for k in (
                        "projectId",
                        "jobId",
                        "submissionId",
                        "artifactDigest",
                        "resultDigest",
                    )
                },
                "state": "private_draft",
                "schemaVersion": 1,
                "createdAt": "2026-12-04T12:00:00Z",
                "draftId": str(uuid4()),
                "checks": result["checks"],
                "capabilities": [],
                "listing": request["listing"],
            }
        return server["draft"]

    monkeypatch.setattr(host, "call", callback)
    return route, owner, other, target, server


def test_prepare_create_retry_and_reopen(game, client, monkeypatch):
    route, owner, _, target, server = game
    endpoint = route + "/marketplace-draft"
    body = {"action": "prepare", **target}
    assert client.post(endpoint, headers=owner, json=body).status_code == 404
    assert (
        "marketplaceDraftAvailable"
        not in client.get(route + "/release-state", headers=owner).json()
    )
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_DRAFTS", "1")
    server["available"] = False
    assert (
        "marketplaceDraftAvailable"
        not in client.get(route + "/release-state", headers=owner).json()
    )
    assert client.post(endpoint, headers=owner, json=body).status_code == 503
    server["available"] = True
    assert client.get(route + "/release-state", headers=owner).json()["marketplaceDraftAvailable"]
    prefill = client.post(endpoint, headers=owner, json=body).json()
    assert prefill["state"] == "prefill" and prefill["artifactDigest"] == target["artifactDigest"]
    assert prefill["capabilities"] == [] and prefill["checks"]["gameBuild"] == "passed"
    assert prefill["assetRights"]["section"] == "assetRights"
    assert prefill["listing"]["license"] == "" and prefill["listing"]["ownership"] == ""
    assert [r["action"] for r in server["calls"]] == ["read"]
    listing = {
        **prefill["listing"],
        "license": "Example license",
        "assetUse": "Original shapes",
        "ownership": "Owned by the test creator",
    }
    create = {**target, "action": "create", "requestId": str(uuid4()), "listing": listing}
    for bad in (
        {"publisherRef": "someone"},
        {"listing": {**listing, "price": "paid"}},
        {"listing": {**listing, "license": "  "}},
        {"listing": {**listing, "capabilities": []}},
    ):
        assert client.post(endpoint, headers=owner, json={**create, **bad}).status_code == 422
    saved = client.post(endpoint, headers=owner, json=create).json()
    assert saved["state"] == "private_draft" and saved["listing"] == listing
    assert client.post(endpoint, headers=owner, json=create).json() == saved
    assert client.post(endpoint, headers=owner, json=body).json() == saved
    assert server["calls"][1] == server["calls"][2]
    assert "source" not in server["calls"][1] and "signedManifest" not in server["calls"][1]
    server["draft"]["artifactDigest"] = "sha256:" + "0" * 64
    assert client.post(endpoint, headers=owner, json=body).status_code == 503


def test_owner_play_current_version_and_attribution(game, client, monkeypatch):
    route, owner, other, target, server = game
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_DRAFTS", "1")
    endpoint = route + "/marketplace-draft"
    prepare = {"action": "prepare", **target}
    assert client.post(endpoint, json=prepare).status_code == 401
    assert client.post(endpoint, headers=other, json=prepare).status_code == 404
    for wrong in ({"artifactDigest": "sha256:" + "0" * 64}, {"submissionId": "old"}):
        assert client.post(endpoint, headers=owner, json={**prepare, **wrong}).status_code == 409
    server["state"] = "unplayed"
    assert (
        "marketplaceDraftAvailable"
        not in client.get(route + "/release-state", headers=owner).json()
    )
    assert client.post(endpoint, headers=owner, json=prepare).json()["error"] == "play_required"
    with monkeypatch.context() as revoked:
        revoked.setattr(
            host, "call", lambda path, request: proof(request["operation"], ownerEpoch="new")
        )
        assert client.post(endpoint, headers=owner, json=prepare).status_code == 403
    jid = route.rsplit("/", 1)[1]
    db = get_state_db()
    data = studio.load(db, jid)
    data["signedReceipt"] = signed(
        "receipt", {**data["signedReceipt"]["receipt"], "submittedBy": "studio-staging-operator"}
    )
    # A valid operator-sealed starter is also ineligible, independently of signature verification.
    body, sign = worker_evidence(
        data
        | {"inventoryDigest": data["signedReceipt"]["receipt"]["submission"]["inventoryDigest"]},
        "signal-run",
        monkeypatch,
    )
    data["validationEnvelope"] = sign(body)
    studio.save(db, data)
    server["state"] = "played"
    assert (
        "marketplaceDraftAvailable"
        not in client.get(route + "/release-state", headers=owner).json()
    )
    assert (
        client.post(endpoint, headers=owner, json=prepare).json()["error"]
        == "creator_submission_required"
    )
    assert server["calls"] == []


@pytest.mark.parametrize("phase", ["release-state", "marketplace-draft"])
def test_revision_during_host_round_trip(game, client, monkeypatch, phase):
    route, owner, _, target, server = game
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_DRAFTS", "1")
    call = host.call

    def revise_on_call(path, request):
        if path.endswith("/" + phase):
            revised = client.post(
                route + "/revise",
                headers=owner,
                json={"parentSubmissionId": target["submissionId"]},
            )
            revised.raise_for_status()
        return call(path, request)

    monkeypatch.setattr(host, "call", revise_on_call)
    response = client.post(
        route + "/marketplace-draft", headers=owner, json={**target, "action": "prepare"}
    )
    assert response.status_code == 409 and response.json()["error"] == "stale_submission"
    assert server["draft"] is None


@pytest.mark.parametrize(
    ("status", "code", "expected"),
    [
        (404, "draft_not_found", "marketplace_draft_missing"),
        (404, "not_found", "integration_unavailable"),
        (404, "preview_not_found", "integration_unavailable"),
        (400, "invalid_request", "marketplace_listing_invalid"),
        (409, "idempotency_conflict", "marketplace_draft_conflict"),
        (409, "draft_exists", "marketplace_draft_conflict"),
        (409, "candidate_unavailable", "marketplace_candidate_unavailable"),
        (409, "play_required", "play_required"),
    ],
)
def test_intake_errors_require_exact_host_response(status, code, expected):
    response = httpx.Response(status, json={"error": code})
    assert host.callback_refusal(response, CALLBACK).payload["error"] == expected
