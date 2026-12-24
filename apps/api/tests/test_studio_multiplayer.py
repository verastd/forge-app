"""Exercise the same OAuth, project and private draft boundaries as the remote Claude tools."""

import base64
import json
import os
import subprocess
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from forge_api.services import studio, studio_validation
from forge_api.services import studio_host as host
from forge_api.services.errors import ApiError
from forge_api.services.state import get_state_db
from forge_api.services.studio_contract import MP_PROFILES, DraftState, canonical, env_key

from .oauth_helpers import register, rpc, use_connector
from .test_creator_submit_oauth import READ, SUBMIT, mint, tools_for
from .test_studio import ASSIGNED_PRODUCT, CODE, ROUTE, finalize_body, proof, setup  # noqa: F401

TOOLS = {"creator_simulate_multiplayer", "creator_inspect_replay"}


def test_multiplayer_scope(client, user_headers, monkeypatch):
    use_connector(monkeypatch, creator_studio=True)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    monkeypatch.setenv("FORGE_STUDIO_MULTIPLAYER", "1")
    registration = register(client, scope=f"{READ} {SUBMIT}")
    read = mint(client, registration, user_headers, READ)
    assert not TOOLS.intersection(tools_for(client, read["access_token"]))
    submit = mint(client, registration, user_headers, SUBMIT)
    assert TOOLS.issubset(tools_for(client, submit["access_token"]))


def test_distinct_parcel_rechecks(monkeypatch):
    monkeypatch.setattr(host, "call", lambda *_: proof(blklot="TEST-002"))
    binding = host.redeem(CODE)
    assert binding["blklot"] == "TEST-002"
    monkeypatch.setattr(host, "call", lambda *_: proof(blklot="TEST-003"))
    with pytest.raises(ApiError, match="entitlement_revoked"):
        host.recheck(binding, "context")
    monkeypatch.setattr(host, "call", lambda *_: proof(blklot="../OTHER"))
    with pytest.raises(ApiError, match="property_outside_pilot"):
        host.redeem(CODE)


@pytest.mark.skipif(not os.getenv("FORGE_STUDIO_MULTIPLAYER_ENGINE"), reason="private Forge engine")
def test_private_engine(client, setup, monkeypatch):  # noqa: F811
    owner, other = setup
    use_connector(monkeypatch, creator_studio=True)
    monkeypatch.setenv("FORGE_STUDIO_CONNECTOR_SUBMIT", "1")
    monkeypatch.setenv("FORGE_STUDIO_MULTIPLAYER", "1")
    monkeypatch.setenv("FORGE_STUDIO_MARKETPLACE_PRODUCT_IDS", "1")
    monkeypatch.setattr(host, "reserve_product", lambda *_: ASSIGNED_PRODUCT)
    monkeypatch.setattr(
        host, "call", lambda _, body: proof(body.get("operation", "context"), blklot="LOT-002")
    )
    client.post(ROUTE + "/connect", headers=owner, json={"code": CODE}).raise_for_status()
    jobs = ROUTE + "/jobs"
    overview = client.get(jobs, headers=owner).json()
    assert overview["propertyName"] == "Parcel LOT-002"
    options = {item["id"]: item["pins"] for item in overview["projectTypes"]}
    assert MP_PROFILES.keys() <= options.keys()
    profile = "mp-turn-table-v1"
    job = client.post(
        jobs,
        headers=owner,
        json={
            "brief": "Make a private dice game.",
            "projectType": profile,
            "expectedPins": options[profile],
        },
    ).json()["jobId"]
    project = client.get(jobs + "/" + job, headers=owner).json()
    assert client.get(jobs + "/" + job, headers=other).status_code == 404
    args = {k: v for k, v in finalize_body(project).items() if k in DraftState.model_fields}
    args.update(seats=4, seed="unit-test")
    registration = register(client, scope=SUBMIT)
    token = mint(client, registration, owner, SUBMIT)["access_token"]

    def call(name, **override):
        response = rpc(
            client, token, "tools/call", {"name": name, "arguments": {**args, **override}}
        )
        return response.json()["result"]

    result = call("creator_simulate_multiplayer")["structuredContent"]
    assert result["deterministic"] and result["seats"] == 4
    assert call("creator_simulate_multiplayer", expectedDraftRevision=2)["isError"]
    replay = call("creator_inspect_replay")["structuredContent"]["replay"]
    assert len(replay[0]["views"]) == 4 and replay[0]["diff"]
    bad = [{"seat": 0, "intent": {"chat": "hello there"}}]
    failed = call("creator_inspect_replay", steps=bad)["structuredContent"]
    assert failed["failedStep"] == 0 and not failed["passed"]
    assert client.get(jobs + "/" + job, headers=owner).json()["draftRevision"] == 1
    client.post(
        jobs + "/" + job + "/finalize", headers=owner, json=finalize_body(project)
    ).raise_for_status()
    assert call("creator_simulate_multiplayer")["isError"]
    if python := os.getenv("FORGE_MP_TEST_VALIDATOR_PYTHON"):
        verify_worker(python, studio.load(get_state_db(), job), monkeypatch)


def verify_worker(python, data, monkeypatch):
    """Use the private repo's isolated HTTP test stack with the real Studio seal."""
    validator = Path(os.environ["FORGE_STUDIO_MULTIPLAYER_ENGINE"]).parent / "property-validator"
    key = Ed25519PrivateKey.from_private_bytes(env_key("FORGE_STUDIO_SIGNING_KEY"))
    public = base64.urlsafe_b64encode(key.public_key().public_bytes_raw()).decode().rstrip("=")
    script = """
import sys, tempfile, json
sys.path.insert(0, "tests")
from test_worker import Stack, studio_trust
from multiplayer import CATALOG
delivery, public = json.load(sys.stdin)
manifest = delivery["signedManifest"]["manifest"]
tenant = manifest["tenantId"]
trust = studio_trust(manifest["issuer"], manifest["keyId"], public, tenant)
profile = manifest["validationProfile"]["id"]
policy = {"tenantId": tenant, "propertyId": manifest["propertyId"], "pluginId": profile,
          "allowAssignedProducts": True, "pins": CATALOG[profile]["pins"]}
with tempfile.TemporaryDirectory() as temp:
    stack = Stack(temp, delivery, [trust], True, policy=policy)
    try:
        stack.authority.overrides = [(200, {"productBinding": "verified"})] * 2
        status, envelope = stack.post("validate", delivery)
        assert status == 200, (status, envelope.get("error"))
        print(json.dumps([stack.public, envelope]))
    finally:
        stack.close()
"""
    response = subprocess.run(
        [python, "-c", script],
        cwd=validator,
        input=canonical([studio_validation.delivery(data), public]),
        capture_output=True,
        check=True,
        timeout=30,
    )
    trust, envelope = json.loads(response.stdout)
    raw = base64.urlsafe_b64decode(trust["publicKey"] + "==")
    monkeypatch.setenv("FORGE_VALIDATOR_PUBLIC_KEY", base64.b64encode(raw).decode())
    monkeypatch.setenv("FORGE_VALIDATOR_KEY_ID", trust["keyId"])
    monkeypatch.setenv("FORGE_VALIDATOR_ISSUER", trust["issuer"])
    assert studio_validation.verify(data, envelope)["status"] == "passed"
    envelope["result"]["candidate"]["rulesByteLength"] += 1
    with pytest.raises(ApiError, match="invalid_validation_evidence"):
        studio_validation.verify(data, envelope)
