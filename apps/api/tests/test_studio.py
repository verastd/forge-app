"""Private Studio through the API using two signed members and synthetic parcel evidence."""

import base64
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services import studio_validation as validator
from forge_api.services.errors import ApiError
from forge_api.services.state import get_state_db, reset_state_db
from forge_api.services.studio_contract import (
    DraftState,
    canonical,
    digest,
    doc_hash,
    fail,
    inventory,
)

from .oauth_helpers import (
    approve,
    authorize_params,
    exchange,
    new_pkce,
    register,
    rpc,
    use_connector,
)

V = json.loads(
    (Path(__file__).resolve().parents[3] / "docs/creator-job-v1/vectors.json").read_text("utf8")
)
ROUTE = "/api/studio"
CODE = "a" * 43
PROPERTY_REF = "8ed1beea-76b9-4de9-bff0-bc85c972496e"
ASSIGNED_PRODUCT = "studio-" + "e" * 32


def proof(operation="context", **fields):
    now = datetime.now(UTC).replace(microsecond=0)
    return {
        "version": 1,
        "decision": "allow",
        "relationship": "owner",
        "operation": operation,
        "subjectRef": "subject-owner",
        "propertyRef": PROPERTY_REF,
        "ownerEpoch": "epoch-7",
        "blklot": "7247028",
        "evidenceRef": "test-check",
        "observedAt": now.isoformat().replace("+00:00", "Z"),
        "expiresAt": (now + timedelta(seconds=30)).isoformat().replace("+00:00", "Z"),
        **fields,
    }


@pytest.fixture
def setup(monkeypatch, tmp_path, auth_headers):
    m = V["signedManifest"]["manifest"]
    starter = {
        k: m[k]
        for k in (
            "propertyId",
            "sdk",
            "template",
            "context",
            "assetRights",
            "validationProfile",
            "hostPolicy",
            "acceptance",
        )
    }
    starter.update(m["filePolicy"], source=V["baseText"], propertyId=PROPERTY_REF)
    path = tmp_path / "starter.json"
    path.write_bytes(canonical(starter))
    monkeypatch.setenv("FORGE_STUDIO_STARTER", str(path))
    monkeypatch.setenv("FORGE_FLAGS_JSON", '{"creator_studio":true}')
    for key in ("SIGNING_KEY", "STORAGE_KEY"):
        monkeypatch.setenv("FORGE_STUDIO_" + key, base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setenv("FORGE_STUDIO_KEY_ID", "studio-test")
    monkeypatch.setattr(
        host, "call", lambda path, payload: proof(payload.get("operation", "context"))
    )
    owner = auth_headers()
    other = auth_headers("1072", "second-account")
    return owner, other


def job(client, owner, *, project_type=None):
    assert client.post(ROUTE + "/connect", headers=owner, json={"code": CODE}).status_code == 200
    body = {"brief": "Display a parcel greeting."}
    if project_type:
        body.update(projectType=project_type, brief="Play a round.")
    req = client.post(ROUTE + "/jobs", headers=owner, json=body)
    assert req.status_code == 200
    return ROUTE + "/jobs/" + req.json()["jobId"]


def test_product_reservation_reuses_pending_project_after_retry(
    client, setup, tmp_path, monkeypatch
):
    from .studio_game_helpers import install_game

    owner, other = setup
    install_game(monkeypatch, tmp_path)
    assert client.post(ROUTE + "/connect", headers=owner, json={"code": CODE}).status_code == 200
    jobs = ROUTE + "/jobs"
    create = {"projectType": "browser-game", "brief": "Build a round of signals."}
    assert client.post(jobs, headers=owner, json=create).status_code == 422
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_PRODUCT_IDS", "1")
    previous = host.call
    attempts = []

    def reserve(path, request):
        if path != host.PRODUCT_CALLBACK:
            return previous(path, request)
        attempts.append(request.copy())
        assert get_state_db().query_one("SELECT project_id FROM studio_product_requests") == {
            "project_id": request["projectId"],
        }
        if len(attempts) == 1:
            raise fail(503, "integration_unavailable")
        return {
            "schemaVersion": 1,
            "projectId": request["projectId"],
            "publisherRef": request["publisherRef"] if len(attempts) > 2 else "gh:404",
            "pluginId": ASSIGNED_PRODUCT,
        }

    monkeypatch.setattr(host, "call", reserve)
    assert client.post(jobs, headers=other, json=create).status_code == 404
    for error in ("integration_unavailable", "invalid_studio_product"):
        response = client.post(jobs, headers=owner, json=create)
        assert (response.status_code, response.json()["error"]) == (503, error)
        assert get_state_db().query_one("SELECT id FROM studio_jobs") is None
    response = client.post(jobs, headers=owner, json=create)
    assert response.status_code == 200
    assert client.post(jobs, headers=owner, json=create).json() == response.json()
    assert len(attempts) == 3 and all(req == attempts[0] for req in attempts)
    result = client.get(jobs + "/" + response.json()["jobId"], headers=owner).json()
    manifest = result["signedManifest"]
    assert manifest["manifest"]["projectId"] == attempts[0]["projectId"]
    assert manifest["manifest"]["marketplaceProductId"] == ASSIGNED_PRODUCT
    key = Ed25519PrivateKey.from_private_bytes(
        base64.b64decode(os.environ["FORGE_STUDIO_SIGNING_KEY"])
    )
    key.public_key().verify(
        base64.urlsafe_b64decode(manifest["signature"] + "=="), canonical(manifest["manifest"])
    )


def finalize_body(data):
    return {
        **V["finalize"],
        "expectedDraftRevision": data["draftRevision"],
        "expectedInventoryDigest": data["inventoryDigest"],
        "jobId": data["job"]["jobId"],
        "submissionId": data["job"]["currentSubmissionId"],
        "manifestDigest": data["job"]["manifestDigest"],
        "expectedBaseRevisionId": data["signedManifest"]["manifest"]["base"]["revisionId"],
    }


def test_vectors_exact_signature_and_bytes():
    inv = inventory(
        {k: v for k, v in (V["baseText"] | V["writes"]).items() if k not in V["tombstones"]}
    )
    assert inv == V["inventory"] and doc_hash(inv) == V["finalize"]["expectedInventoryDigest"]
    key = Ed25519PublicKey.from_public_bytes(
        base64.urlsafe_b64decode(V["publicKeyRawBase64url"] + "=")
    )
    for name in ("receipt", "manifest"):
        envelope = V["signed" + name.capitalize()]
        assert doc_hash(envelope[name]) == envelope[name + "Digest"]
        key.verify(
            base64.urlsafe_b64decode(envelope["signature"] + "=="), canonical(envelope[name])
        )


def test_owner_resumes_and_second_signed_in_member_is_denied(client, setup):
    owner, other = setup
    route = job(client, owner)
    original = client.get(route, headers=owner).json()
    # Database close/reopen stands in for a new API process serving the same private store.
    reset_state_db()
    assert client.get(route, headers=owner).json() == original
    assert client.get(ROUTE + "/jobs", headers=owner).json()["jobIds"] == [original["job"]["jobId"]]
    assert client.post(ROUTE + "/jobs", headers=owner, json={"brief": "Open again"}).json() == {
        "jobId": original["job"]["jobId"]
    }
    update = {"path": "src/main.js", "text": "different", "expectedDigest": None}
    for method, suffix, payload in [
        ("GET", "", None),
        ("PUT", "/file", update),
        ("POST", "/finalize", finalize_body(original)),
        ("POST", "/preview", None),
    ]:
        denied = client.request(method, route + suffix, json=payload, headers=other)
        assert denied.status_code == 404 and denied.json() == {"error": "not_found"}
    assert client.get(route).status_code == 401
    assert client.post(ROUTE + "/connect", headers=other, json={"code": CODE}).status_code == 409
    assert (
        client.post(ROUTE + "/connect", headers=other, json={"code": "c" * 43}).status_code == 403
    )
    assert client.get(route, headers=owner).json() == original


def test_exact_inventory_replay_and_revocation(client, setup, monkeypatch):
    owner, _ = setup
    route = job(client, owner)
    data = client.get(route, headers=owner).json()
    for path, text in {**V["writes"], **dict.fromkeys(V["tombstones"])}.items():
        prior = next(f["digest"] for f in data["inventory"]["files"] if f["path"] == path)
        body = {"path": path, "text": text, "expectedDigest": prior}
        assert client.put(route + "/file", headers=owner, json=body).status_code == 200
        assert client.put(route + "/file", headers=owner, json=body).status_code == 409
    current = client.get(route, headers=owner).json()
    assert current["inventory"] == V["inventory"]
    body = finalize_body(current)
    assert (
        client.post(route + "/finalize", headers=owner, json=finalize_body(data)).status_code == 409
    )
    sealed = client.post(route + "/finalize", headers=owner, json=body).json()
    sign_key = Ed25519PrivateKey.from_private_bytes(
        base64.b64decode(os.environ["FORGE_STUDIO_SIGNING_KEY"])
    )
    sign_key.public_key().verify(
        base64.urlsafe_b64decode(sealed["signature"] + "=="), canonical(sealed["receipt"])
    )
    assert sealed["receipt"]["totalBytes"] == 60
    for key in (body["idempotencyKey"], "fresh-key"):
        assert (
            client.post(
                route + "/finalize", headers=owner, json={**body, "idempotencyKey": key}
            ).json()
            == sealed
        )
    assert (
        client.post(
            route + "/finalize", headers=owner, json={**body, "expectedDraftRevision": 1}
        ).json()["error"]
        == "idempotency_conflict"
    )
    assert len(get_state_db().query_all("SELECT submission FROM studio_outbox")) == 1
    encrypted = get_state_db().query_one("SELECT content FROM studio_jobs")["content"]
    assert b"export const" not in encrypted and b"Display a parcel" not in encrypted
    monkeypatch.setattr(host, "call", lambda p, b: proof(b["operation"], ownerEpoch="next-epoch"))
    assert client.get(route, headers=owner).status_code == 403
    assert client.post(route + "/finalize", headers=owner, json=body).status_code == 403


def test_failed_authority_never_discloses_source(client, setup, monkeypatch):
    owner, _ = setup
    route = job(client, owner)

    def unavailable(*args):
        raise fail(503, "integration_unavailable")

    monkeypatch.setattr(host, "call", unavailable)
    reply = client.get(route, headers=owner)
    assert reply.status_code == 503 and "source" not in reply.json()
    monkeypatch.setenv("FORGE_FLAGS_JSON", '{"creator_studio":false}')
    assert client.get(route, headers=owner).status_code == 404


def test_untrusted_worker_cannot_publish_a_preview(client, setup, monkeypatch):
    owner, _ = setup
    route = job(client, owner)
    body = finalize_body(client.get(route, headers=owner).json())
    client.post(route + "/finalize", headers=owner, json=body).raise_for_status()
    monkeypatch.setenv("FORGE_VALIDATOR_ORIGIN", "https://validator.example")
    monkeypatch.setattr(host, "post_json", lambda *args: {"result": {"status": "passed"}})
    validator.tick()
    data = client.get(route, headers=owner).json()
    assert data["job"]["state"] == "validation_unavailable"
    assert "validation" not in data
    assert client.post(route + "/preview", headers=owner).status_code == 409
    assert get_state_db().query_one("SELECT complete FROM studio_outbox")["complete"] == 0


def test_file_retry_and_revision_after_rejection(client, setup):
    from forge_api.services import studio

    owner, _ = setup
    route = job(client, owner)
    current = client.get(route, headers=owner).json()
    edit = {
        "path": "src/extra.css",
        "text": ".label {}",
        "expectedDigest": None,
        "idempotencyKey": "write-1",
    }
    write = client.put(route + "/file", headers=owner, json=edit).json()
    assert client.put(route + "/file", headers=owner, json=edit).json() == write
    assert client.put(route + "/file", headers=owner, json={**edit, "text": ""}).status_code == 409
    current = client.get(route, headers=owner).json()
    body = finalize_body(current)
    sealed = client.post(route + "/finalize", headers=owner, json=body).json()
    db = get_state_db()
    saved = studio.load(db, body["jobId"])
    saved["job"]["state"] = "validation_rejected"
    saved["validation"] = {
        "status": "rejected",
        "diagnostics": [{"message": "Remove the extra file."}],
    }
    saved["validationEnvelope"] = {"fixture": True}
    studio.save(db, saved)
    parent = {"parentSubmissionId": body["submissionId"]}
    child = client.post(route + "/revise", headers=owner, json=parent).json()
    assert child["submissionId"] != body["submissionId"]
    assert client.post(route + "/revise", headers=owner, json=parent).json() == child
    assert client.post(route + "/finalize", headers=owner, json=body).json() == sealed
    current = client.get(route, headers=owner).json()
    fixed = {**finalize_body(current), "idempotencyKey": "try-again"}
    next_receipt = client.post(route + "/finalize", headers=owner, json=fixed).json()
    assert next_receipt["receipt"]["parentSubmissionId"] == body["submissionId"]
    assert next_receipt["receipt"]["receiptId"] != sealed["receipt"]["receiptId"]


def test_preview_binding_and_expiry(monkeypatch):

    host_origin = "https://parcel.example"
    monkeypatch.setenv("FORGE_STUDIO_HOST_ORIGIN", host_origin)
    monkeypatch.setenv("FORGE_STUDIO_CALLBACK_ORIGIN", host.STAGING_CALLBACK_ORIGIN)
    binding = proof("preview")
    data = {
        "job": {"jobId": "job", "currentSubmissionId": "submission"},
        "validation": {"artifactDigest": "digest"},
        "validationEnvelope": {},
    }
    answer = {
        **binding,
        "state": "playable",
        "jobId": "job",
        "submissionId": "submission",
        "artifactDigest": "digest",
        "previewUrl": host_origin + "/?forgePreview=10000000-0000-4000-8000-000000000001",
    }
    monkeypatch.setattr(host, "call", lambda *args: answer)
    assert host.preview(binding, data) == answer["previewUrl"]
    for change in (
        {"propertyRef": "other"},
        {"artifactDigest": "other"},
        {"previewUrl": "https://elsewhere.example/"},
        {"previewUrl": answer["previewUrl"].replace(host_origin, host.STAGING_CALLBACK_ORIGIN)},
        {"expiresAt": "2020-01-01T00:00:00Z"},
    ):
        monkeypatch.setattr(host, "call", lambda *args, patch=change: {**answer, **patch})
        with pytest.raises(ApiError) as failure:
            host.preview(binding, data)
        assert failure.value.status_code == 503


@pytest.mark.parametrize(
    "patch",
    [
        {"expiresAt": "2020-01-01T00:00:00Z"},
        {"version": 2},
        {"relationship": "visitor"},
        {"subjectRef": ""},
        {"observedAt": "?"},
    ],
)
def test_malformed_or_expired_authority_fails_closed(patch):

    with pytest.raises(ApiError) as failure:
        host.decision(proof(**patch), "context")
    assert failure.value.status_code == 503


def worker_evidence(data, project_type, monkeypatch):
    receipt = data["signedReceipt"]["receipt"]
    manifest = data["signedManifest"]["manifest"]
    content = b"<p>Hello</p>"
    artifact = inventory({"index.html": content.decode()})["files"][0]
    output = {
        "type": "forge.validator.output-inventory.v1",
        "schemaVersion": "1.0",
        "files": [artifact],
    }
    candidate = {
        "entry": "index.html",
        "pluginId": manifest.get(
            "marketplaceProductId", "signal-run" if project_type else "local-plugin"
        ),
        "mediaType": "text/html; charset=utf-8",
        "artifactDigest": artifact["digest"],
        "inventory": output,
        "inventoryDigest": doc_hash(output),
    }
    signer = Ed25519PrivateKey.generate()
    public = base64.b64encode(signer.public_key().public_bytes_raw()).decode()
    monkeypatch.setenv("FORGE_VALIDATOR_PUBLIC_KEY", public)
    monkeypatch.setenv("FORGE_VALIDATOR_ISSUER", "test-worker")
    monkeypatch.setenv("FORGE_VALIDATOR_KEY_ID", "k1")
    monkeypatch.setenv("FORGE_STUDIO_PLUGIN_ID", "local-plugin")
    body = {
        **{
            k: receipt[k]
            for k in (
                "receiptId",
                "submissionId",
                "submittedBy",
                "propertyId",
                "ownershipEpoch",
                "submissionDigest",
            )
        },
        **{
            k: receipt["submission"][k]
            for k in ("tenantId", "jobId", "projectId", "manifestDigest")
        },
        "type": "forge.validator.result.v1",
        "schemaVersion": "1.0",
        "issuer": "test-worker",
        "keyId": "k1",
        "attempt": 1,
        "runId": "run-test",
        "receiptDigest": data["signedReceipt"]["receiptDigest"],
        "pins": {k: manifest[k] for k in validator.PINS},
        "capabilities": [],
        "sourceInventoryDigest": data["inventoryDigest"],
        "profileImplementationDigest": receipt["validationProfileDigest"],
        "status": "passed",
        "checks": dict.fromkeys(
            [
                "studioSeal",
                "sourceInventory",
                "pinnedPolicy",
                "gameBuild" if project_type else "greetingBuild",
            ],
            "passed",
        ),
        "candidate": candidate,
        "diagnostics": [],
    }

    if project_type:
        private = studio.load(get_state_db(), data["job"]["jobId"])
        data.update({k: private[k] for k in ("gameConsumer", "authorReferences")})
        body["dependencyLockDigest"] = doc_hash("test-worker-lock")
        body["checks"]["hostPreview"] = "pending"
    if "marketplaceProductId" in manifest:
        body["marketplaceProductId"] = manifest["marketplaceProductId"]

    def sign(result):
        return {
            "result": result,
            "resultDigest": doc_hash(result),
            "signature": base64.urlsafe_b64encode(signer.sign(canonical(result)))
            .decode()
            .rstrip("="),
        }

    return body, sign


@pytest.mark.parametrize("project_type", [None, "signal-run"])
def test_signed_worker_result_cannot_move_between_jobs(
    client, setup, monkeypatch, tmp_path, project_type
):
    from .studio_game_helpers import install_game

    owner, _ = setup
    if project_type:
        install_game(monkeypatch, tmp_path)
    route = job(client, owner, project_type=project_type)
    data = client.get(route, headers=owner).json()
    request = finalize_body(data)
    data["signedReceipt"] = client.post(route + "/finalize", headers=owner, json=request).json()
    receipt = data["signedReceipt"]["receipt"]
    body, sign = worker_evidence(data, project_type, monkeypatch)
    candidate = body["candidate"]
    envelope = sign(body)
    if project_type:
        for patch in (
            {"dependencyLockDigest": doc_hash("unapproved")},
            {"checks": {**body["checks"], "hostPreview": "passed"}},
            {"checks": {**body["checks"], "greetingBuild": "passed"}},
        ):
            with pytest.raises(ApiError):
                validator.verify(data, sign({**body, **patch}))
    wrong_build = "greetingBuild" if project_type else "gameBuild"
    wrong_checks = dict.fromkeys(
        ["studioSeal", "sourceInventory", "pinnedPolicy", wrong_build], "passed"
    )
    with pytest.raises(ApiError):
        validator.verify(data, sign({**body, "checks": wrong_checks}))
    with pytest.raises(ApiError):
        validator.verify(data, sign({**body, "jobId": "another-job"}))
    with pytest.raises(ApiError):
        validator.verify(data, {**envelope, "result": {**body, "runId": "changed"}})
    assert validator.verify(data, envelope)["artifactDigest"] == candidate["artifactDigest"]
    rejected = {k: v for k, v in body.items() if k != "candidate"}
    rejected.update(status="rejected", diagnostics=[{"message": "Fix the label"}])
    if project_type:
        rejected["checks"] = {**body["checks"], "gameBuild": "rejected"}
    assert validator.verify(data, sign(rejected)) == {
        "status": "rejected",
        "diagnostics": [{"message": "Fix the label"}],
    }
    monkeypatch.setenv("FORGE_VALIDATOR_ORIGIN", "https://validator.example")
    monkeypatch.setattr(host, "post_json", lambda *args: envelope)
    validator.tick()
    assert client.get(route, headers=owner).json()["job"]["state"] == "preview_requested"
    assert get_state_db().query_one("SELECT complete FROM studio_outbox")["complete"] == 1
    if project_type:
        target = {
            "submissionId": receipt["submissionId"],
            "artifactDigest": candidate["artifactDigest"],
        }
        preview = route + "/preview"
        assert client.post(preview, json=target).status_code == 401
        assert client.post(preview, headers=setup[1], json=target).status_code == 404
        assert client.post(preview, headers=owner).status_code == 409
        with monkeypatch.context() as valid_host:

            def verified_preview(binding, saved):
                assert saved["validationEnvelope"] == envelope
                return "https://host.example/?private"

            valid_host.setattr(host, "preview", verified_preview)
            assert client.post(preview, headers=owner, json=target).status_code == 200
            valid_host.setenv("FORGE_VALIDATOR_PUBLIC_KEY", base64.b64encode(b"x" * 32).decode())
            assert client.post(preview, headers=owner, json=target).status_code == 503

    # An update gets a new submission; the validated bytes and signed worker evidence stay intact.
    from forge_api.services.studio_contract import unpack

    job_id, submission = data["job"]["jobId"], data["job"]["currentSubmissionId"]
    target = {"submissionId": submission, "artifactDigest": "sha256:" + "0" * 64}
    assert client.post(route + "/preview", headers=owner, json=target).status_code == 409
    assert (
        client.post(
            route + "/revise", headers=owner, json={"parentSubmissionId": "old"}
        ).status_code
        == 409
    )
    parent = {"parentSubmissionId": submission}
    next_submission = client.post(route + "/revise", headers=owner, json=parent).json()
    assert next_submission["submissionId"] != submission
    assert client.post(route + "/revise", headers=owner, json=parent).json() == next_submission
    assert client.get(route + "/release-state", headers=owner).status_code == 409
    fresh = client.get(route, headers=owner).json()
    assert fresh["parentSubmissionId"] == submission and fresh["source"] == data["source"]
    assert "validation" not in fresh and "signedReceipt" not in fresh
    row = get_state_db().query_one(
        "SELECT content FROM studio_attempts WHERE job=? AND submission=?", (job_id, submission)
    )
    archived = unpack(job_id, row["content"])
    assert archived["validationEnvelope"] == envelope and archived["source"] == fresh["source"]


def test_release_read_bound_to_owner_and_validated_submission(client, setup, monkeypatch):
    from forge_api.services import studio

    owner, other = setup
    route = job(client, owner)
    data = client.get(route, headers=owner).json()
    job_id, submission = data["job"]["jobId"], data["job"]["currentSubmissionId"]
    assert client.get(route + "/release-state", headers=owner).status_code == 409
    db = get_state_db()
    data = studio.load(db, job_id)
    digest = "sha256:" + "b" * 64
    data["validation"] = {"status": "passed", "artifactDigest": digest}
    data["job"]["state"] = "preview_requested"
    studio.save(db, data)
    monkeypatch.setenv("FORGE_STUDIO_HOST_ORIGIN", "https://host.example")
    original_call = host.call
    shape = {
        "jobId": job_id,
        "submissionId": submission,
        "propertyRef": proof()["propertyRef"],
        "ownerEpoch": proof()["ownerEpoch"],
        "artifactDigest": digest,
        "state": "active",
        "receiptId": "host-receipt",
        "revision": 2,
        "parcelUrl": "https://host.example/?forgeParcel=7247028",
    }
    reply = shape.copy()

    def callback(path, payload):
        if path == "/api/forge/studio/recheck":
            return original_call(path, payload)
        assert path == "/api/forge/studio/release-state"
        assert payload == {
            "jobId": job_id,
            "submissionId": submission,
            "artifactDigest": digest,
            "propertyRef": proof()["propertyRef"],
            "subjectRef": proof()["subjectRef"],
            "expectedEpoch": proof()["ownerEpoch"],
        }
        return reply

    monkeypatch.setattr(host, "call", callback)
    for state in ("unplayed", "played", "approved", "active", "superseded"):
        reply.update(state=state, artifactDigest=None if state == "unplayed" else digest)
        response = client.get(route + "/release-state", headers=owner)
        assert response.status_code == 200
        assert response.json()["state"] == state and response.json()["receiptId"] == "host-receipt"
        assert "propertyRef" not in response.json()
    for patch in (
        {"submissionId": "other"},
        {"jobId": "other"},
        {"ownerEpoch": "other"},
        {"propertyRef": "other"},
        {"artifactDigest": "wrong"},
        {"receiptId": None},
        {"revision": True},
        {"parcelUrl": "https://other.example/"},
        {"state": "other"},
    ):
        reply = {**shape, **patch}
        assert client.get(route + "/release-state", headers=owner).status_code == 503
    assert client.get(route + "/release-state", headers=other).status_code == 404
    for action in ("approve", "activate", "rollback"):
        assert client.post(route + "/" + action, headers=owner).status_code == 404


def test_private_host_transport(monkeypatch):
    import httpx

    monkeypatch.setenv("FORGE_STUDIO_HOST_ORIGIN", "https://parcel.example")
    monkeypatch.setenv("FORGE_STUDIO_HOST_TOKEN", "a" * 48)

    def response(status):
        def post(url, **kwargs):
            assert url == "https://parcel.example/api/forge/studio/redeem"
            assert kwargs["headers"] == {"Authorization": "Bearer " + "a" * 48}
            assert kwargs["follow_redirects"] is False and kwargs["trust_env"] is False
            return httpx.Response(status, json=proof(), request=httpx.Request("POST", url))

        return post

    monkeypatch.setattr(host.httpx, "post", response(200))
    assert host.redeem(CODE)["blklot"] == "7247028"
    for status, expected in ((302, 503), (401, 503), (403, 503), (503, 503)):
        monkeypatch.setattr(host.httpx, "post", response(status))
        with pytest.raises(ApiError) as error:
            host.redeem(CODE)
        assert error.value.status_code == expected


@pytest.mark.parametrize(
    ("path", "status", "body", "reported_status", "code"),
    [
        ("redeem", 403, {"error": "attestation_required"}, 403, "attestation_required"),
        ("recheck", 403, {"error": "not_invited"}, 403, "not_invited"),
        ("redeem", 401, {"error": "sign_in_required"}, 401, "host_sign_in_required"),
        ("redeem", 401, {"error": "service_auth_required"}, 503, "integration_unavailable"),
        ("redeem", 403, {"error": "banned", "scope": "platform"}, 403, "banned"),
        ("redeem", 403, {"decision": "deny", "error": "no_current_authority"}, 410,
         "handoff_unusable"),
        ("recheck", 403, {"decision": "deny", "error": "no_current_authority"}, 403,
         "authority_denied"),
        ("redeem", 403, {"decision": "deny", "reason": "no_current_authority"}, 403,
         "entitlement_revoked"),
        ("redeem", 410, {"error": "handoff_expired"}, 410, "handoff_expired"),
        ("redeem", 403, {"error": "unknown"}, 503, "integration_unavailable"),
        ("release-state", 409, {"error": "digest_changed"}, 409, "stale_submission"),
        ("redeem", 403, None, 503, "integration_unavailable"),
    ],
)
def test_host_refusals(monkeypatch, path, status, body, reported_status, code):
    import httpx

    from forge_api.services.errors import ApiError

    monkeypatch.setenv("FORGE_STUDIO_HOST_ORIGIN", "https://parcel.example")
    monkeypatch.setenv("FORGE_STUDIO_HOST_TOKEN", "s" * 48)

    def refused(url, **kwargs):
        request = httpx.Request("POST", url)
        if body is None:
            return httpx.Response(status, text="<html>Access denied</html>", request=request)
        return httpx.Response(status, json=body, request=request)

    monkeypatch.setattr(host.httpx, "post", refused)
    with pytest.raises(ApiError) as error:
        host.call("/api/forge/studio/" + path, {})
    assert error.value.status_code == reported_status
    assert error.value.payload == {"error": code}


def test_dedicated_callback_credentials_and_destinations(monkeypatch):
    import httpx

    from forge_api.services.errors import ApiError

    browser = "https://multyverz-meadowbrook-staging.vercel.app"
    edge_token = "test-callback-edge"
    service_token = "s" * 48
    monkeypatch.setenv("FORGE_STUDIO_HOST_ORIGIN", browser)
    monkeypatch.setenv("FORGE_STUDIO_HOST_TOKEN", service_token)
    monkeypatch.setenv("FORGE_STUDIO_CALLBACK_ORIGIN", host.STAGING_CALLBACK_ORIGIN)
    monkeypatch.setenv("FORGE_STUDIO_CALLBACK_EDGE_TOKEN", edge_token)
    seen = []

    def post(url, **kwargs):
        seen.append(url)
        assert kwargs["headers"] == {
            "Authorization": "Bearer " + service_token,
            "x-vercel-protection-bypass": edge_token,
        }
        assert kwargs["follow_redirects"] is False and kwargs["trust_env"] is False
        return httpx.Response(
            307, headers={"Location": browser}, request=httpx.Request("POST", url)
        )

    monkeypatch.setattr(host.httpx, "post", post)
    for path in sorted(host.STUDIO_CALLBACK_PATHS):
        with pytest.raises(ApiError, match="integration_unavailable"):
            host.call(path, {})
    assert seen == [
        host.STAGING_CALLBACK_ORIGIN + path for path in sorted(host.STUDIO_CALLBACK_PATHS)
    ]
    seen.clear()
    with pytest.raises(ApiError):
        host.call("/api/forge/validator/authority", {})
    for wrong in (
        browser,
        "https://multyverz-meadowbrook-callbacks.vercel.app",
        host.STAGING_CALLBACK_ORIGIN + ".example",
        "",
    ):
        monkeypatch.setenv("FORGE_STUDIO_CALLBACK_ORIGIN", wrong)
        with pytest.raises(ApiError):
            host.redeem(CODE)
    monkeypatch.delenv("FORGE_STUDIO_CALLBACK_ORIGIN")
    with pytest.raises(ApiError):
        host.redeem(CODE)
    monkeypatch.setenv("FORGE_STUDIO_CALLBACK_ORIGIN", host.STAGING_CALLBACK_ORIGIN)
    monkeypatch.delenv("FORGE_STUDIO_CALLBACK_EDGE_TOKEN")
    with pytest.raises(ApiError):
        host.redeem(CODE)
    monkeypatch.delenv("FORGE_STUDIO_CALLBACK_ORIGIN")
    with pytest.raises(ApiError):
        host.redeem(CODE)
    assert seen == []

    monkeypatch.setenv("FORGE_STUDIO_CALLBACK_ORIGIN", host.STAGING_CALLBACK_ORIGIN)
    monkeypatch.setenv("FORGE_STUDIO_CALLBACK_EDGE_TOKEN", edge_token)

    def ok(url, **kwargs):
        assert (
            url
            == "https://multyverz-meadowbrook-callbacks-staging.vercel.app/api/forge/studio/redeem"
        )
        assert kwargs["headers"]["x-vercel-protection-bypass"] == edge_token
        return httpx.Response(200, json=proof(), request=httpx.Request("POST", url))

    monkeypatch.setattr(host.httpx, "post", ok)
    assert host.redeem(CODE)["blklot"] == "7247028"


def test_connector_reads_only_current_owners_job_manifest(client, setup, monkeypatch):
    owner, other = setup
    use_connector(monkeypatch, creator_studio=True)
    selected = job(client, owner)
    job_id = selected.split("/")[-1]
    registration = register(client, scope="forge.creator.read")

    def token(headers):
        key = new_pkce()
        params = authorize_params(registration, key, scope="forge.creator.read")
        code = approve(client, params, headers)
        return exchange(client, registration, code, key).json()["access_token"]

    def call(access, name, args=None):
        return rpc(client, access, "tools/call", {"name": name, "arguments": args or {}}).json()[
            "result"
        ]

    own_token = token(owner)
    other_token = token(other)
    assert call(own_token, "creator_list_jobs")["structuredContent"]["jobIds"] == [job_id]
    args = {"jobId": job_id}
    manifest = call(own_token, "creator_get_job_manifest", args)
    assert manifest["isError"] is False
    assert (
        manifest["structuredContent"]
        == client.get(selected, headers=owner).json()["signedManifest"]
    )
    for case in (
        call(other_token, "creator_get_job_manifest", args),
        call(other_token, "creator_list_jobs"),
        call(own_token, "creator_get_job_manifest", {"jobId": "invalid"}),
    ):
        assert case["isError"] is True and "structuredContent" not in case

    def revoked(*args):
        raise fail(403, "entitlement_revoked")

    monkeypatch.setattr(host, "call", revoked)
    assert call(own_token, "creator_get_job_manifest", args)["isError"] is True
    assert call(own_token, "creator_list_jobs")["isError"] is True


@pytest.fixture
def connector_draft(client, setup, monkeypatch):
    owner, other = setup
    use_connector(monkeypatch, creator_studio=True)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    route = job(client, owner)
    job_id = route.split("/")[-1]
    registration = register(client, scope="forge.creator.submit")

    def token(headers):
        key = new_pkce()
        params = authorize_params(registration, key, scope="forge.creator.submit")
        return exchange(client, registration, approve(client, params, headers), key).json()[
            "access_token"
        ]

    owner_token, other_token = token(owner), token(other)

    def call(tool, args, *, other_account=False):
        access = other_token if other_account else owner_token
        return rpc(
            client, access, "tools/call", {"name": "creator_" + tool, "arguments": args}
        ).json()["result"]

    return owner, route, job_id, call


def success(result):
    assert result["isError"] is False, result["content"]
    return result["structuredContent"]


def error(result, expected):
    assert result["isError"] is True and "structuredContent" not in result
    assert expected in result["content"][0]["text"]


def observed(status):
    return {key: status[key] for key in DraftState.model_fields}


def test_connector_read_edit_seal_and_property_transfer(
    client, connector_draft, monkeypatch, caplog
):
    owner, route, job_id, call = connector_draft
    locator = {"jobId": job_id}
    status = success(call("get_submission_status", locator))
    raw = client.get(route, headers=owner).json()
    path = "src/main.js"
    file = next(item for item in status["files"] if item["path"] == path)
    read = {**observed(status), "path": path, "expectedDigest": file["digest"]}
    assert raw["source"][path] not in str(status)
    assert "Display a parcel greeting." not in str(status)
    original = success(call("read_source_file", read))
    assert original["text"] == raw["source"][path] and original["nextOffsetBytes"] is None
    new_text = "export const privateLabel = 'Parcel 🏠';\r\n"
    edit = {**read, "text": new_text, "idempotencyKey": "test-edit"}
    seal = {**observed(status), "idempotencyKey": "test-finalize"}
    for tool, args in (
        ("get_submission_status", locator),
        ("read_source_file", read),
        ("submit_source_file", edit),
        ("finalize_submission", seal),
    ):
        error(call(tool, args, other_account=True), "(404)")
    result = success(call("submit_source_file", edit))
    assert result["bytes"] == len(new_text.encode()) and result["digest"] == digest(
        new_text.encode()
    )
    assert success(call("submit_source_file", edit)) == result
    error(call("submit_source_file", {**edit, "text": new_text + "!"}), "idempotency_conflict")
    error(call("read_source_file", read), "stale_submission")
    error(call("finalize_submission", seal), "stale_submission")
    updated = success(call("get_submission_status", locator))
    assert (
        result["draftRevision"]
        == updated["expectedDraftRevision"]
        == status["expectedDraftRevision"] + 1
    )
    assert updated["expectedInventoryDigest"] == result["inventoryDigest"]
    current_read = {**observed(updated), "path": path, "expectedDigest": result["digest"]}
    assert success(call("read_source_file", current_read))["text"] == new_text
    updated_seal = {**observed(updated), "idempotencyKey": "test-finalize"}
    envelope = success(call("finalize_submission", updated_seal))
    receipt = envelope["receipt"]
    assert receipt["channel"] == "mcp" and receipt["submittedBy"] == raw["job"]["createdBy"]
    assert receipt["submission"]["inventoryDigest"] == updated["expectedInventoryDigest"]
    pub = Ed25519PrivateKey.from_private_bytes(
        base64.b64decode(os.environ["FORGE_STUDIO_SIGNING_KEY"])
    ).public_key()
    pub.verify(base64.urlsafe_b64decode(envelope["signature"] + "=="), canonical(receipt))
    for key in ("test-finalize", "new-finalize-key"):
        assert (
            success(call("finalize_submission", {**updated_seal, "idempotencyKey": key}))
            == envelope
        )
    assert success(call("submit_source_file", edit)) == result  # late replay after seal
    error(call("submit_source_file", {**edit, "idempotencyKey": "late-edit"}), "submission_sealed")
    assert success(call("get_submission_status", locator))["signedReceipt"] == envelope
    assert client.get(route, headers=owner).json()["signedReceipt"] == envelope
    assert len(get_state_db().query_all("SELECT submission FROM studio_outbox")) == 1
    monkeypatch.setattr(
        host, "call", lambda p, b: proof(b["operation"], ownerEpoch="after-transfer")
    )
    for tool, args in (
        ("get_submission_status", locator),
        ("read_source_file", current_read),
        ("submit_source_file", edit),
        ("finalize_submission", updated_seal),
    ):
        error(call(tool, args), "entitlement_revoked")
    assert "privateLabel" not in caplog.text and raw["source"][path] not in caplog.text


def test_connector_document_guards_and_exact_utf8_pages(connector_draft):
    _, _, job_id, call = connector_draft
    locator = {"jobId": job_id}
    status = success(call("get_submission_status", locator))
    guard = observed(status)
    file = {"path": "src/example.js", "expectedDigest": None}
    # UTF-8 boundaries cross 32 KiB while the complete replacement fits in 48 KiB.
    text = "a" * 32767 + "🏠" + "z" * (49152 - 32771)
    write = {**guard, **file, "text": text, "idempotencyKey": "multibyte"}
    bad = {
        "submissionId": "another",
        "manifestDigest": digest(b"manifest"),
        "expectedBaseRevisionId": "wrong-base",
        "expectedDraftRevision": 200,
        "expectedInventoryDigest": digest(b"inventory"),
    }
    for field, value in bad.items():
        error(call("submit_source_file", {**write, field: value}), "stale_submission")
    error(call("submit_source_file", {**write, "text": "🏠" * 12289}), "source_limit")
    error(call("submit_source_file", {**write, "expectedDigest": digest(b"wrong")}), "stale_file")
    error(call("submit_source_file", {**write, "text": "x\x00y"}), "invalid_text")
    error(call("submit_source_file", {**write, "path": "../invalid.js"}), "invalid_path")
    assert success(call("get_submission_status", locator)) == status
    result = success(call("submit_source_file", write))
    assert result["bytes"] == 49152
    status = success(call("get_submission_status", locator))
    read = {**observed(status), "path": file["path"], "expectedDigest": result["digest"]}
    error(call("read_source_file", {**read, "expectedDigest": digest(b"wrong")}), "stale_file")
    error(call("read_source_file", {**read, "offsetBytes": 32768}), "invalid_offset")
    first = success(call("read_source_file", read))
    assert first["nextOffsetBytes"] == len(first["text"].encode()) == 32767
    second = success(call("read_source_file", {**read, "offsetBytes": first["nextOffsetBytes"]}))
    assert second["nextOffsetBytes"] is None and second["totalBytes"] == 49152
    assert first["text"] + second["text"] == text
    db = get_state_db()
    assert db.query_one("SELECT COUNT(*) AS n FROM studio_connector_usage")["n"] == 1


def test_concurrent_connector_writes_serialize_one_revision(connector_draft):
    _, _, job_id, call = connector_draft
    status = success(call("get_submission_status", {"jobId": job_id}))

    def submit(index):
        return call(
            "submit_source_file",
            {
                **observed(status),
                "path": f"src/file{index}.js",
                "expectedDigest": None,
                "text": "1",
                "idempotencyKey": f"parallel-{index}",
            },
        )

    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(submit, range(2)))
    assert sum(not result["isError"] for result in replies) == 1
    error(next(result for result in replies if result["isError"]), "stale_submission")
    after = success(call("get_submission_status", {"jobId": job_id}))
    assert after["expectedDraftRevision"] == status["expectedDraftRevision"] + 1


def test_connector_budgets_corrections_and_receipts(client, connector_draft):
    owner, route, job_id, call = connector_draft
    db = get_state_db()
    actor = client.get(route, headers=owner).json()["job"]["createdBy"]
    now = int(time.time())
    for action, n in (("edit", 29), ("finalize", 9)):
        for _ in range(n):
            db.execute("INSERT INTO studio_connector_usage VALUES (?,?,?)", (actor, action, now))
    locator = {"jobId": job_id}
    status = success(call("get_submission_status", locator))
    edit = {
        **observed(status),
        "path": "src/new.js",
        "text": "hello",
        "expectedDigest": None,
        "idempotencyKey": "first",
    }
    edited = success(call("submit_source_file", edit))
    assert success(call("submit_source_file", edit)) == edited
    status = success(call("get_submission_status", locator))
    error(
        call(
            "submit_source_file",
            {
                **edit,
                **observed(status),
                "expectedDigest": edited["digest"],
                "idempotencyKey": "over-budget",
            },
        ),
        "Retry after",
    )
    request = {**observed(status), "idempotencyKey": "seal-first"}
    seal = success(call("finalize_submission", request))
    assert success(call("finalize_submission", {**request, "idempotencyKey": "replay"})) == seal
    parent = status["submissionId"]
    # The correction tool is only for rejected submissions.
    data = studio.load(db, job_id)
    data["job"]["state"] = "preview_requested"
    studio.save(db, data)
    error(
        call("begin_submission", {**locator, "rejectedSubmissionId": parent}),
        "owner_update_required",
    )
    # Equivalent to a stored, signed worker rejection verified by the delivery service.
    data = studio.load(db, job_id)
    data["job"]["state"] = "validation_rejected"
    data["validation"] = {"status": "rejected", "diagnostics": [{"message": "Use a greeting."}]}
    data["validationEnvelope"] = {"fixture": True}
    studio.save(db, data)
    assert success(call("get_submission_status", locator))["validation"] == data["validation"]
    correction = {**locator, "rejectedSubmissionId": parent}
    child = success(call("begin_submission", correction))
    assert (
        child["submissionId"] != parent and success(call("begin_submission", correction)) == child
    )
    archived = success(call("get_submission_status", {**locator, "submissionId": parent}))
    assert archived["current"] is False and archived["signedReceipt"] == seal
    assert archived["validation"]["diagnostics"] == [{"message": "Use a greeting."}]
    status = success(call("get_submission_status", locator))
    complete = {**observed(status), "idempotencyKey": "seal-second"}
    error(call("finalize_submission", complete), "creator_rate_limited")
    assert success(call("finalize_submission", request)) == seal
    db.execute(
        "UPDATE studio_connector_usage SET used_at=? WHERE action='finalize'", (now - 86401,)
    )
    final = success(call("finalize_submission", complete))
    assert final["receipt"]["parentSubmissionId"] == parent and final["receipt"]["channel"] == "mcp"
    assert len(db.query_all("SELECT submission FROM studio_outbox")) == 2


def test_signed_inventory_limits_apply_below_pilot_ceilings():
    files = {"src/a.js": "é", "src/b.js": "x"}
    assert (
        len(inventory(files, {"maxFiles": 2, "maxFileBytes": 2, "maxSubmissionBytes": 3})["files"])
        == 2
    )
    for limits in ({"maxFiles": 1}, {"maxFileBytes": 1}, {"maxSubmissionBytes": 2}):
        with pytest.raises(ApiError) as err:
            inventory(files, limits)
        assert err.value.status_code == 413 and err.value.payload["error"] == "source_limit"


def test_connector_deletion_requires_observed_file_and_cannot_seal_missing_deliverable(
    connector_draft,
):
    _, _, job_id, call = connector_draft
    locator = {"jobId": job_id}
    status = success(call("get_submission_status", locator))
    path = "src/main.js"
    file = next(f for f in status["files"] if f["path"] == path)
    delete = {
        **observed(status),
        "path": path,
        "expectedDigest": file["digest"],
        "text": None,
        "idempotencyKey": "remove-first",
    }
    error(call("submit_source_file", {**delete, "expectedDigest": None}), "stale_file")
    removed = success(call("submit_source_file", delete))
    assert removed["deleted"] is True and removed["path"] == path
    assert success(call("submit_source_file", delete)) == removed
    status = success(call("get_submission_status", locator))
    assert all(f["path"] != path for f in status["files"])
    error(
        call("finalize_submission", {**observed(status), "idempotencyKey": "required"}),
        "missing_deliverables",
    )
    assert get_state_db().query_one("SELECT COUNT(*) AS n FROM studio_outbox")["n"] == 0
    restored = success(
        call(
            "submit_source_file",
            {
                **observed(status),
                "path": path,
                "expectedDigest": None,
                "text": "a replacement",
                "idempotencyKey": "restore",
            },
        )
    )
    assert restored["deleted"] is False
