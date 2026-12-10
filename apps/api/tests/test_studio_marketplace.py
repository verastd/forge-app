"""Exercise the signed-member BFF path with an exact signed game and a private intake."""

from uuid import uuid4

import httpx
import pytest

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services import studio_validation as validator
from forge_api.services.errors import ApiError
from forge_api.services.state import get_state_db
from forge_api.services.studio_contract import doc_hash, fail, signed
from forge_api.services.studio_marketplace import CALLBACK

from .studio_game_helpers import install_game
from .test_studio import (  # noqa: F401
    ASSIGNED_PRODUCT,
    PROPERTY_REF,
    finalize_body,
    job,
    proof,
    setup,
    worker_evidence,
)


@pytest.fixture
def game(client, setup, tmp_path, monkeypatch, request):  # noqa: F811
    owner, other = setup
    project_type = getattr(request, "param", "signal-run")
    if project_type:
        install_game(monkeypatch, tmp_path)
    else:
        monkeypatch.setattr(
            "forge_api.services.studio_marketplace.read_reference",
            lambda data, section: {"section": section},
        )
    if project_type == "browser-game":
        monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_PRODUCT_IDS", "1")
        previous = host.call

        def reserve(path, request):
            if path != host.PRODUCT_CALLBACK:
                return previous(path, request)
            return {
                "schemaVersion": 1,
                "projectId": request["projectId"],
                "publisherRef": request["publisherRef"],
                "pluginId": ASSIGNED_PRODUCT,
            }

        monkeypatch.setattr(host, "call", reserve)
    route = job(client, owner, project_type=project_type)
    data = client.get(route, headers=owner).json()
    data["signedReceipt"] = client.post(
        route + "/finalize", headers=owner, json=finalize_body(data)
    ).json()
    result, sign = worker_evidence(data, project_type, monkeypatch)
    envelope = sign(result)
    if project_type == "browser-game":
        stored = studio.load(get_state_db(), data["job"]["jobId"])
        with pytest.raises(ApiError, match="invalid_validation_evidence"):
            validator.verify(
                stored,
                sign({**result, "candidate": {**result["candidate"], "pluginId": "signal-run"}}),
            )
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
                "propertyRef": PROPERTY_REF,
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
    assert prefill["listing"]["license"] == "Multyverz free pilot, play only"
    assert prefill["listing"]["ownership"] == ""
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
        (404, "review_unavailable", "marketplace_review_unavailable"),
        (404, "preview_not_found", "integration_unavailable"),
        (400, "invalid_request", "marketplace_listing_invalid"),
        (409, "idempotency_conflict", "marketplace_draft_conflict"),
        (409, "draft_exists", "marketplace_draft_conflict"),
        (409, "review_changed", "marketplace_review_changed"),
        (409, "invalid_transition", "marketplace_review_changed"),
        (409, "candidate_unavailable", "marketplace_candidate_unavailable"),
        (409, "play_required", "play_required"),
    ],
)
def test_intake_errors_require_exact_host_response(status, code, expected):
    response = httpx.Response(status, json={"error": code})
    assert host.callback_refusal(response, CALLBACK).payload["error"] == expected


def enable_saved_game(game, client, monkeypatch):
    route, owner, other, target, server = game
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_DRAFTS", "1")
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_REVIEWS", "1")
    endpoint = route + "/marketplace-draft"

    def post(body, headers=owner):
        return client.post(endpoint, json={**target, **body}, headers=headers)

    listing = {
        **post({"action": "prepare"}).json()["listing"],
        "assetUse": "Original shapes",
        "ownership": "Fixture creator",
        "license": "Fixture license",
    }
    saved = post({"action": "create", "requestId": str(uuid4()), "listing": listing}).json()
    assert saved["reviewEnabled"] and [r["action"] for r in server["calls"]] == ["read", "create"]
    coordinates = {
        k: saved[k]
        for k in ("projectId", "jobId", "submissionId", "artifactDigest", "resultDigest", "draftId")
    }
    status = {
        **coordinates,
        "schemaVersion": 1,
        "status": "private_draft",
        "revision": 0,
        "nextActor": "creator",
        "receiptId": None,
        "updatedAt": None,
        "reason": None,
    }
    passthrough = host.call
    calls = []

    def callback(path, request):
        if path != CALLBACK or request["action"] in ("create", "read"):
            return passthrough(path, request)
        calls.append(request)
        assert all(request[k] == v for k, v in coordinates.items())
        assert request["publisherRef"] == server["calls"][0]["publisherRef"]
        return dict(status)

    monkeypatch.setattr(host, "call", callback)
    return post, saved, status, calls


def test_saved_review_exact_receipts_and_archived_withdraw(game, client, monkeypatch):
    post, saved, receipt, calls = enable_saved_game(game, client, monkeypatch)
    route, owner, other, _, _ = game
    base = {"draftId": saved["draftId"]}
    status = {**base, "action": "review_status"}
    submit = {**base, "action": "submit_review", "requestId": str(uuid4()), "expectedRevision": 0}
    assert post(status).json()["revision"] == 0
    for headers, code in [({}, 401), (other, 404)]:
        assert post(submit, headers).status_code == code
    assert len(calls) == 1
    for extra in (
        {"listing": saved["listing"]},
        {"publisherRef": "another"},
        {"expectedRevision": False},
        {"requestId": ""},
        {"draftId": "bad"},
    ):
        assert post({**submit, **extra}).status_code == 422
    receipt.update(
        status="submitted",
        receiptId=str(uuid4()),
        revision=1,
        nextActor="reviewer",
        updatedAt="2026-12-04T12:01:00Z",
    )
    first = post(submit).json()
    assert first["status"] == "submitted" and first == post(submit).json()
    assert calls[-1] == calls[-2] and calls[-1]["requestId"] == submit["requestId"]
    assert set(calls[-1]) == {
        "action",
        "schemaVersion",
        "subjectRef",
        "propertyRef",
        "expectedEpoch",
        "publisherRef",
        "projectId",
        "jobId",
        "submissionId",
        "artifactDigest",
        "resultDigest",
        "draftId",
        "requestId",
        "expectedRevision",
    }
    assert (
        client.post(
            route + "/revise", headers=owner, json={"parentSubmissionId": saved["submissionId"]}
        ).status_code
        == 200
    )
    archived = client.get(
        route, params={"submissionId": saved["submissionId"]}, headers=owner
    ).json()
    assert archived["lookupMarketplaceDraft"] and not archived["current"]
    assert post({"action": "lookup_saved"}).json()["draftId"] == saved["draftId"]
    assert post(submit).json()["error"] == "stale_submission"
    assert post({"action": "prepare"}).json()["error"] == "stale_submission"
    receipt.update(
        status="changes_requested", revision=3, nextActor="creator", reason="Adjust contrast."
    )
    assert post(status).json()["reason"] == "Adjust contrast."
    withdraw = {
        **base,
        "action": "withdraw_review",
        "requestId": str(uuid4()),
        "expectedRevision": 3,
    }
    receipt.update(status="withdrawn", revision=4, receiptId=str(uuid4()), reason=None)
    assert post(withdraw).json()["revision"] == 4
    assert post(status).json()["status"] == "withdrawn"


@pytest.mark.parametrize(
    "bad",
    [
        {"draftId": str(uuid4())},
        {"resultDigest": "sha256:" + "f" * 64},
        {"status": "published"},
        {"receiptId": str(uuid4())},
        {"revision": False},
        {"schemaVersion": True},
        {"nextActor": "reviewer"},
        {"reason": "unsolicited"},
        {"updatedAt": "invalid"},
    ],
)
def test_mismatched_review_response_fails_closed(game, client, monkeypatch, bad):
    post, saved, receipt, _ = enable_saved_game(game, client, monkeypatch)
    receipt.update(bad)
    response = post({"action": "review_status", "draftId": saved["draftId"]})
    assert (
        response.status_code == 503 and response.json()["error"] == "marketplace_review_unavailable"
    )


def test_unsupported_or_unacknowledged_transition(game, client, monkeypatch):
    post, saved, _, calls = enable_saved_game(game, client, monkeypatch)
    submit = {
        "action": "submit_review",
        "draftId": saved["draftId"],
        "requestId": str(uuid4()),
        "expectedRevision": 0,
    }
    assert post(submit).json()["error"] == "marketplace_review_unavailable"
    monkeypatch.delenv("FORGE_STUDIO_MARKETPLACE_REVIEWS")
    assert post(submit).status_code == 404
    reopen = post({"action": "prepare"}).json()
    assert reopen["state"] == "private_draft" and "reviewEnabled" not in reopen
    assert len(calls) == 1


def test_private_approval_is_bound_to_build_listing_and_claim(game, client, monkeypatch):
    post, saved, receipt, _ = enable_saved_game(game, client, monkeypatch)
    db = get_state_db()
    data = studio.load(db, saved["jobId"])
    status = {"action": "review_status", "draftId": saved["draftId"]}
    approval = {
        "manifestDigest": data["validationEnvelope"]["result"]["manifestDigest"],
        "listingDigest": doc_hash(saved["listing"]),
        "claimReceiptId": str(uuid4()),
        "publicationAuthorized": False,
    }
    decision = {
        **receipt,
        "status": "approved_private",
        "revision": 3,
        "receiptId": str(uuid4()),
        "updatedAt": "2026-12-04T13:00:00Z",
        "privateApproval": approval,
    }

    def check(**changes):
        receipt.clear()
        receipt.update({**decision, **changes})
        return post(status)

    assert check().json()["privateApproval"] == approval
    for bad in (
        {"privateApproval": None},
        {"privateApproval": {k: v for k, v in approval.items() if k != "publicationAuthorized"}},
        *(
            {"privateApproval": {**approval, "publicationAuthorized": v}}
            for v in (True, 0, "false")
        ),
        {"privateApproval": {**approval, "manifestDigest": "sha256:" + "0" * 64}},
        {"privateApproval": {**approval, "listingDigest": "sha256:" + "0" * 64}},
        {"privateApproval": {**approval, "claimReceiptId": "invalid"}},
        {"privateApproval": {**approval, "claimReceiptId": decision["receiptId"]}},
        {"nextActor": "reviewer"},
        {"revision": 1},
        {"status": "withdrawn"},
    ):
        assert check(**bad).json()["error"] == "marketplace_review_unavailable"
    receipt.clear()
    receipt.update({k: v for k, v in decision.items() if k != "privateApproval"})
    assert post(status).status_code == 503
    # A draft created before listing digests were stored still has its original host receipt.
    del data["marketplaceListingDigest"]
    studio.save(db, data)
    assert check().json()["privateApproval"] == approval
    assert studio.load(db, saved["jobId"])["marketplaceListingDigest"] == approval["listingDigest"]
    assert post({**status, "action": "approve_private"}).status_code == 422
    del receipt["privateApproval"]
    receipt.update(status="withdrawn", revision=4, receiptId=str(uuid4()))
    withdrawn = post(
        {**status, "action": "withdraw_review", "requestId": str(uuid4()), "expectedRevision": 3}
    )
    assert withdrawn.json()["status"] == "withdrawn" and "privateApproval" not in withdrawn.json()


def test_original_draft_id_recovers_legacy_archived_receipt(game, client, monkeypatch):
    post, saved, _, _ = enable_saved_game(game, client, monkeypatch)
    route, owner, _, target, _ = game
    db = get_state_db()
    old = studio.load(db, saved["jobId"])
    del old["marketplaceDraftId"]
    studio.save(db, old)
    client.post(
        route + "/revise", headers=owner, json={"parentSubmissionId": target["submissionId"]}
    ).raise_for_status()
    original = {"submissionId": target["submissionId"]}
    assert "marketplaceReview" not in client.get(route, params=original, headers=owner).json()
    monkeypatch.setattr(host, "release_state", lambda *_: pytest.fail("unexpected playback check"))
    post({"action": "review_status", "draftId": saved["draftId"]}).raise_for_status()
    assert client.get(route, params=original, headers=owner).json()["marketplaceReview"] == {
        k: saved[k]
        for k in ("draftId", "jobId", "submissionId", "projectId", "artifactDigest", "resultDigest")
    }


@pytest.mark.parametrize("archived", [False, True])
def test_quarantine_keeps_only_owner_receipt_access(game, client, monkeypatch, archived):
    post, saved, receipt, calls = enable_saved_game(game, client, monkeypatch)
    route, owner, other, target, _ = game
    original = {"submissionId": target["submissionId"]}
    status = {"action": "review_status", "draftId": saved["draftId"]}
    mutation = {**status, "requestId": str(uuid4()), "expectedRevision": 1}
    receipt.update(
        status="submitted",
        receiptId=str(uuid4()),
        revision=1,
        nextActor="reviewer",
        updatedAt="2026-12-04T12:01:00Z",
    )
    if archived:
        revised = client.post(
            route + "/revise",
            headers=owner,
            json={
                "parentSubmissionId": target["submissionId"],
            },
        ).json()
        assert "marketplaceReview" not in client.get(route, headers=owner, params=revised).json()
    candidate = client.get(route, params=original, headers=owner).json()["marketplaceReview"]
    assert candidate == {k: saved[k] for k in candidate}
    assert candidate["draftId"] == saved["draftId"]
    assert client.get(route, params=original, headers=other).status_code == 404

    real = host.call

    def quarantined(path, request):
        if path.endswith("/release-state"):
            raise host.callback_refusal(
                httpx.Response(409, json={"error": "release_blocked"}), path
            )
        return real(path, request)

    monkeypatch.setattr(host, "call", quarantined)
    assert post({**mutation, "action": "submit_review"}).json()["error"] == (
        "stale_submission" if archived else "release_blocked"
    )
    assert post(status, other).status_code == 404
    assert post({**mutation, "action": "withdraw_review"}, other).status_code == 404
    assert post({**status, "artifactDigest": "sha256:" + "0" * 64}).status_code == 409
    assert not calls
    assert post(status).json()["status"] == "submitted"
    receipt.update(status="withdrawn", revision=2, nextActor="creator", receiptId=str(uuid4()))
    assert post({**mutation, "action": "withdraw_review"}).json()["revision"] == 2
    assert post(status).json()["status"] == "withdrawn"
    assert [r["action"] for r in calls] == ["review_status", "withdraw_review", "review_status"]
    monkeypatch.setattr(host, "call", lambda path, body: proof(body["operation"], ownerEpoch="new"))
    assert post(status).status_code == 403
    assert post({**mutation, "action": "withdraw_review"}).status_code == 403
