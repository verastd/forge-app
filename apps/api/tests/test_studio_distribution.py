"""Creator consent through a signed-in Studio receipt and checked public release materials."""

import base64
import json
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services.state import get_state_db
from forge_api.services.studio_contract import canonical, doc_hash, fail
from forge_api.services.studio_distribution_proof import matches_free_distribution
from forge_api.services.studio_marketplace import CALLBACK

from .test_studio import ASSIGNED_PRODUCT, PROPERTY_REF, setup  # noqa: F401
from .test_studio_marketplace import enable_saved_game, game  # noqa: F401


@pytest.fixture
def approved(game, client, monkeypatch):  # noqa: F811
    post, saved, receipt, _ = enable_saved_game(game, client, monkeypatch)
    data = studio.load(get_state_db(), saved["jobId"])
    result = data["validationEnvelope"]["result"]
    decision_id = str(uuid4())
    receipt.update(
        status="approved_private",
        revision=3,
        receiptId=decision_id,
        nextActor="creator",
        updatedAt="2026-12-04T13:00:00Z",
        privateApproval={
            "publicationAuthorized": False,
            "manifestDigest": result["manifestDigest"],
            "listingDigest": doc_hash(saved["listing"]),
            "claimReceiptId": str(uuid4()),
        },
    )
    context = {
        k: saved[k]
        for k in ("draftId", "jobId", "projectId", "submissionId", "artifactDigest", "resultDigest")
    }
    context.update(
        schemaVersion=1,
        approvalReceiptId=decision_id,
        revision=3,
        publisherRef=result["submittedBy"],
        pluginId=result["candidate"]["pluginId"],
        version=saved["listing"]["version"],
        price="free",
        studioManifestDigest=result["manifestDigest"],
        privateListingDigest=doc_hash(saved["listing"]),
        sentinelPolicyVersion="1.2.0",
        publicationAuthorized=False,
        expiresAt=(datetime.now(UTC) + timedelta(minutes=2)).isoformat().replace("+00:00", "Z"),
    )
    previous = host.call

    def callback(path, request):
        if path != CALLBACK or request["action"] != "publication_context":
            return previous(path, request)
        assert set(request) == {
            "schemaVersion",
            "action",
            "subjectRef",
            "propertyRef",
            "expectedEpoch",
            "publisherRef",
            "projectId",
            "jobId",
            "submissionId",
            "draftId",
            "artifactDigest",
            "resultDigest",
            "approvalReceiptId",
            "expectedRevision",
        }
        if (
            receipt["status"] != "approved_private"
            or request["approvalReceiptId"] != receipt["receiptId"]
            or request["expectedRevision"] != receipt["revision"]
        ):
            raise fail(409, "marketplace_review_changed")
        return context.copy()

    monkeypatch.setattr(host, "call", callback)
    target = {"draftId": saved["draftId"], "approvalReceiptId": decision_id, "expectedRevision": 3}
    return post, saved, receipt, context, target


@pytest.mark.parametrize(
    ("game", "plugin_id"),
    [(None, "local-plugin"), ("browser-game", ASSIGNED_PRODUCT)],
    indirect=["game"],
)
def test_marketplace_identity_is_bound_to_its_signed_build_and_consent(
    approved, plugin_id, monkeypatch
):
    post, saved, _, context, target = approved
    monkeypatch.setenv("FORGE_STUDIO_FREE_DISTRIBUTION", "1")
    read = {"action": "distribution_status", **target}
    offer = post(read).json()
    assert offer["scope"]["pluginId"] == plugin_id
    authorization = {
        **target,
        "action": "authorize_free_distribution",
        "requestId": str(uuid4()),
        "expectedScopeDigest": offer["scopeDigest"],
    }
    with monkeypatch.context() as swapped:
        swapped.setitem(context, "pluginId", "some-other-product")
        assert post(authorization).status_code == 503
    consent = post(authorization).json()["consentReceipt"]
    assert consent["consent"]["scope"] == offer["scope"]
    if plugin_id == ASSIGNED_PRODUCT:
        data = studio.load(get_state_db(), saved["jobId"])
        manifest = data["signedManifest"]
        validation = data["validationEnvelope"]["result"]
        assert (
            manifest["manifest"]["marketplaceProductId"]
            == validation["candidate"]["pluginId"]
            == plugin_id
        )
        assert (
            data["signedReceipt"]["receipt"]["submission"]["manifestDigest"]
            == manifest["manifestDigest"]
        )
        assert consent["consent"]["scope"]["studioManifestDigest"] == manifest["manifestDigest"]
        signer = Ed25519PrivateKey.from_private_bytes(
            base64.b64decode(os.environ["FORGE_STUDIO_SIGNING_KEY"])
        )
        signer.public_key().verify(
            base64.urlsafe_b64decode(consent["signature"] + "=="), canonical(consent["consent"])
        )
    queued = get_state_db().query_one("SELECT plugin FROM studio_release_dispatch")
    assert queued == {"plugin": plugin_id}


def test_only_an_explicit_current_creator_decision_is_signed(approved, game, client, monkeypatch):  # noqa: F811
    post, saved, review, context, target = approved
    read = {"action": "distribution_status", **target}
    assert post(read).status_code == 404
    assert (
        "distributionAvailable"
        not in post({"action": "review_status", "draftId": target["draftId"]}).json()
    )
    monkeypatch.setenv("FORGE_STUDIO_FREE_DISTRIBUTION", "1")
    assert post({"action": "review_status", "draftId": target["draftId"]}).json()[
        "distributionAvailable"
    ]
    offer = post(read).json()
    assert offer["consentReceipt"] is None and offer["scopeDigest"] == doc_hash(offer["scope"])
    claim = "/api/studio/release-dispatch/claim"
    finish = "/api/studio/release-dispatch/finish"
    assert client.post(claim).status_code == 404
    token = str(uuid4())
    worker = {"Authorization": "Bearer " + token}
    monkeypatch.setenv("FORGE_STUDIO_RELEASE_DISPATCH_TOKEN", token)
    assert client.post(claim, headers=game[1]).status_code == 403
    scope_env = "FORGE_STUDIO_RELEASE_DISPATCH_SCOPE"
    monkeypatch.delenv(scope_env, raising=False)
    assert client.post(claim, headers=worker).status_code == 503
    monkeypatch.setenv(scope_env, "{}")
    assert client.post(claim, headers=worker).status_code == 503
    coordinator_scope = {
        "plugin": offer["scope"]["pluginId"],
        "publisher": offer["scope"]["publisherRef"],
        "property_ref": PROPERTY_REF,
    }
    monkeypatch.setenv(scope_env, json.dumps(coordinator_scope))
    assert client.post(claim, headers=worker).json() == {"release": None}
    assert (
        offer["scope"]["publicListing"]["assetUse"] == saved["listing"]["assetUse"]
        and offer["scope"]["publicListing"]["ownership"] == saved["listing"]["ownership"]
    )
    assert saved["listing"]["audience"] == "private_review"
    assert offer["scope"]["publicListing"] == {**saved["listing"], "audience": "public"}
    authorize = {
        **target,
        "action": "authorize_free_distribution",
        "requestId": str(uuid4()),
        "expectedScopeDigest": offer["scopeDigest"],
    }
    for headers, status in (({}, 401), (game[2], 404)):
        assert post(authorize, headers).status_code == status
    for field, value in (
        ("audience", "public_marketplace"),
        ("publisherRef", "different"),
        ("publicationAuthorized", True),
    ):
        assert post({**authorize, field: value}).status_code == 422
    for field, value in (
        ("approvalReceiptId", str(uuid4())),
        ("expectedRevision", 2),
        ("expectedScopeDigest", "sha256:" + "f" * 64),
        ("submissionId", "different"),
        ("artifactDigest", "sha256:" + "0" * 64),
    ):
        assert post({**authorize, field: value}).status_code == 409
    assert post(read).json()["consentReceipt"] is None
    confirmed = post(authorize).json()
    assert confirmed == post(read).json() == post(authorize).json()
    assert confirmed == post({**authorize, "requestId": str(uuid4())}).json()
    assert confirmed["consentReceipt"]["consent"]["publicationAuthorized"] is False
    with monkeypatch.context() as foreign:
        foreign.setenv(scope_env, json.dumps({**coordinator_scope, "property_ref": str(uuid4())}))
        assert client.post(claim, headers=worker).json() == {"release": None}
    dispatched = client.post(claim, headers=worker)
    assert dispatched.headers["cache-control"] == "private, no-store"
    work = dispatched.json()["release"]
    assert work == {
        "scopeDigest": offer["scopeDigest"],
        "jobId": saved["jobId"],
        "submissionId": saved["submissionId"],
        "draftId": saved["draftId"],
        "approvalReceiptId": target["approvalReceiptId"],
        "pluginId": "signal-run",
        "version": saved["listing"]["version"],
        "attempt": 1,
        "leaseId": work["leaseId"],
        "leaseExpiresAt": work["leaseExpiresAt"],
    }
    assert client.post(claim, headers=worker).json() == {"release": None}
    completion = {
        "scopeDigest": work["scopeDigest"],
        "leaseId": work["leaseId"],
        "outcome": "processed",
    }
    evidence = "/api/studio/release-dispatch/evidence"
    lease = {k: completion[k] for k in ("scopeDigest", "leaseId")}
    assert client.post(evidence, headers=game[1], json=lease).status_code == 403
    with monkeypatch.context() as unconfigured:
        unconfigured.delenv(scope_env)
        assert client.post(evidence, headers=worker, json=lease).status_code == 503
        assert client.post(finish, headers=worker, json=completion).status_code == 503
    packet = client.post(evidence, headers=worker, json=lease).json()
    assert packet["distributionConsent"] == confirmed["consentReceipt"]
    assert set(packet) == {
        "scopeDigest",
        "distributionConsent",
        "signedManifest",
        "signedReceipt",
        "validationEnvelope",
        "source",
    }
    assert (
        client.post(
            finish, headers=worker, json={**completion, "leaseId": str(uuid4())}
        ).status_code
        == 409
    )
    assert client.post(finish, headers=worker, json=completion).json() == {"recorded": True}
    assert client.post(evidence, headers=worker, json=lease).status_code == 409
    assert client.post(finish, headers=worker, json=completion).status_code == 409
    review["status"] = "withdrawn"
    assert post(read).status_code == 409 and post(authorize).status_code == 409
    review.update(status="approved_private", receiptId=str(uuid4()), revision=6)
    context.update(approvalReceiptId=review["receiptId"], revision=6)
    next_target = {**read, "expectedRevision": 6, "approvalReceiptId": review["receiptId"]}
    assert post(next_target).json()["consentReceipt"] is None
    assert (
        post({**authorize, **next_target, "action": "authorize_free_distribution"}).status_code
        == 409
    )
    route, owner, *_ = game
    assert (
        client.post(
            route + "/revise", headers=owner, json={"parentSubmissionId": saved["submissionId"]}
        ).status_code
        == 200
    )
    assert "distributionConsent" not in studio.load(get_state_db(), saved["jobId"])
    assert post(next_target).status_code == 409


def test_expired_or_inconsistent_host_terms_cannot_issue(approved, game, monkeypatch):  # noqa: F811
    post, saved, _, context, target = approved
    monkeypatch.setenv("FORGE_STUDIO_FREE_DISTRIBUTION", "1")
    read = {**target, "action": "distribution_status"}
    offer = post(read).json()
    action = {
        **target,
        "action": "authorize_free_distribution",
        "requestId": str(uuid4()),
        "expectedScopeDigest": offer["scopeDigest"],
    }
    for field, value in (
        ("publicationAuthorized", True),
        ("publicationAuthorized", 0),
        ("artifactDigest", "sha256:" + "f" * 64),
        ("version", "8.0.0"),
        ("studioManifestDigest", "sha256:" + "a" * 64),
        ("expectedRevision", 3),
    ):
        with monkeypatch.context() as m:
            m.setitem(context, field, value)
            assert post(action).status_code == 503
    with monkeypatch.context() as m:
        m.setitem(context, "expiresAt", "2000-01-01T00:00:00Z")
        assert post(action).status_code == 403
    with monkeypatch.context() as m:
        m.setitem(game[4]["draft"]["listing"], "license", "A changed license")
        m.setitem(context, "privateListingDigest", doc_hash(game[4]["draft"]["listing"]))
        assert post(action).status_code == 409
    assert post(read).json()["consentReceipt"] is None


def test_distribution_preflight_binds_verified_bytes_and_current_context(approved, monkeypatch):
    post, saved, private, context, target = approved
    monkeypatch.setenv("FORGE_STUDIO_FREE_DISTRIBUTION", "1")
    draft = post({**target, "action": "distribution_status"}).json()
    reply = post(
        {
            **target,
            "action": "authorize_free_distribution",
            "expectedScopeDigest": draft["scopeDigest"],
            "requestId": str(uuid4()),
        }
    ).json()
    scope, envelope = reply["scope"], reply["consentReceipt"]
    key = Ed25519PrivateKey.from_private_bytes(
        base64.b64decode(os.environ["FORGE_STUDIO_SIGNING_KEY"])
    ).public_key()
    materials = {
        k: scope[k]
        for k in (
            "approvalReceiptId",
            "artifactDigest",
            "privateListingDigest",
            "releaseManifestDigest",
            "publicListingDigest",
            "publicMediaDigests",
            "behaviorDigest",
            "sentinelPolicyVersion",
        )
    }
    manifest = {
        "id": "signal-run",
        "version": saved["listing"]["version"],
        "entry": "index.html",
        "capabilities": [],
        "files": [
            {
                "path": "index.html",
                "size": len(b"<p>Hello</p>"),
                "sha256": scope["artifactDigest"][7:],
            }
        ],
    }
    args = dict(
        context=context,
        public_key=key,
        key_id=os.environ["FORGE_STUDIO_KEY_ID"],
        now=datetime.now(UTC),
        binding={k: scope[k] for k in ("subjectRef", "propertyRef", "expectedEpoch")},
        public_scope=materials,
        public_listing=canonical(scope["publicListing"]),
        release_manifest=canonical(manifest),
    )
    assert matches_free_distribution(envelope, **args)
    assert not matches_free_distribution(
        envelope, **{**args, "context": {**context, "sentinelReview": None}}
    )
    staged = {"scope": materials, "scopeDigest": doc_hash(materials)}
    assert matches_free_distribution(
        envelope, **{**args, "context": {**context, "sentinelReview": staged}}
    )
    assert not matches_free_distribution(
        envelope,
        **{
            **args,
            "context": {
                **context,
                "sentinelReview": {
                    **staged,
                    "scope": {**materials, "behaviorDigest": "sha256:" + "0" * 64},
                },
            },
        },
    )
    assert not matches_free_distribution(None, **args) and not matches_free_distribution(
        private, **args
    )
    for field, value in (
        ("version", "1.2.3"),
        ("publisherRef", "different"),
        ("approvalReceiptId", str(uuid4())),
        ("revision", 4),
        ("artifactDigest", "sha256:" + "0" * 64),
        ("resultDigest", "sha256:" + "1" * 64),
        ("studioManifestDigest", "sha256:" + "2" * 64),
        ("privateListingDigest", "sha256:" + "3" * 64),
        ("expiresAt", "2000-01-01T00:00:00Z"),
    ):
        assert not matches_free_distribution(
            envelope, **{**args, "context": {**context, field: value}}
        )
    for field, value in (
        ("audience", "private_review"),
        ("license", "other"),
        ("price", "paid"),
        ("summary", "new description"),
        ("capabilities", ["data:read"]),
    ):
        altered = {**scope["publicListing"], field: value}
        assert not matches_free_distribution(
            envelope, **{**args, "public_listing": canonical(altered)}
        )
    for field, value in (
        ("publicMediaDigests", ["sha256:" + "f" * 64]),
        ("behaviorDigest", "sha256:" + "e" * 64),
    ):
        assert not matches_free_distribution(
            envelope, **{**args, "public_scope": {**materials, field: value}}
        )
    assert not matches_free_distribution(
        envelope, **{**args, "release_manifest": args["release_manifest"] + b" "}
    )
    assert not matches_free_distribution(
        envelope, **{**args, "binding": {**args["binding"], "expectedEpoch": "old"}}
    )
    assert not matches_free_distribution(
        envelope, **{**args, "public_key": Ed25519PrivateKey.generate().public_key()}
    )
    assert not matches_free_distribution(
        {**envelope, "consent": {**envelope["consent"], "publicationAuthorized": True}}, **args
    )


def test_new_attempt_fences_consent(approved, game, client, monkeypatch):  # noqa: F811
    post, saved, _, _, target = approved
    monkeypatch.setenv("FORGE_STUDIO_FREE_DISTRIBUTION", "1")
    offer = post({**target, "action": "distribution_status"}).json()
    previous = host.call
    route, owner, *_ = game

    def revise_after_host_read(path, request):
        answer = previous(path, request)
        if request.get("action") == "publication_context":
            client.post(
                route + "/revise", headers=owner, json={"parentSubmissionId": saved["submissionId"]}
            ).raise_for_status()
        return answer

    monkeypatch.setattr(host, "call", revise_after_host_read)
    response = post(
        {
            **target,
            "action": "authorize_free_distribution",
            "expectedScopeDigest": offer["scopeDigest"],
            "requestId": str(uuid4()),
        }
    )
    assert response.status_code == 409
    db = get_state_db()
    assert "distributionConsent" not in studio.load(db, saved["jobId"])
    assert "distributionConsent" not in studio.archived_submission(
        db, saved["jobId"], saved["submissionId"]
    )
