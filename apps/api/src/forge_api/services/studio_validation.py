"""Deliver committed submissions to private Forge and verify its signed response."""

import asyncio
import base64
import logging
import os
import re
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from forge_api.services import flags, studio
from forge_api.services import studio_host as host
from forge_api.services.errors import ApiError
from forge_api.services.state import StateDB, get_state_db
from forge_api.services.studio_contract import (
    PROJECT_TYPES,
    STUDIO_PRODUCT_ID,
    VALIDATION_PINS,
    Doc,
    GameConsumer,
    canonical,
    doc_hash,
    env_key,
    fail,
    inventory,
)

PINS = VALIDATION_PINS
log = logging.getLogger(__name__)


def delivery(data: Doc) -> Doc:
    source = data["source"]
    return {
        "signedManifest": data["signedManifest"],
        "signedReceipt": data["signedReceipt"],
        "inventory": inventory(source),
        "files": {p: base64.b64encode(t.encode()).decode() for p, t in source.items()},
    }


def verify(data: Doc, envelope: Doc) -> Doc:
    r = data["signedReceipt"]["receipt"]
    m = data["signedManifest"]["manifest"]
    s = r["submission"]
    try:
        body = envelope["result"]
        sig = base64.b64decode(envelope["signature"] + "==", altchars=b"-_", validate=True)
        Ed25519PublicKey.from_public_bytes(env_key("FORGE_VALIDATOR_PUBLIC_KEY")).verify(
            sig, canonical(body)
        )
        profile = PROJECT_TYPES[data.get("projectType", "greeting")]
        multiplayer = profile.build_check == "multiplayerBuild"
        expected = {
            **{k: s[k] for k in ("tenantId", "projectId", "jobId", "manifestDigest")},
            **{
                k: r[k]
                for k in (
                    "receiptId",
                    "submissionId",
                    "submittedBy",
                    "propertyId",
                    "ownershipEpoch",
                    "submissionDigest",
                )
            },
            "type": "forge.validator.result.v1",
            "schemaVersion": "1.0",
            "issuer": os.environ["FORGE_VALIDATOR_ISSUER"],
            "keyId": os.environ["FORGE_VALIDATOR_KEY_ID"],
            "attempt": 1,
            "receiptDigest": data["signedReceipt"]["receiptDigest"],
            "sourceInventoryDigest": s["inventoryDigest"],
            "capabilities": [],
            "pins": {k: m[k] for k in PINS},
            "profileImplementationDigest": r["validationProfileDigest"],
        }
        if multiplayer and body.get("status") == "passed":
            import json

            settings = json.loads(data["source"]["src/match.json"])
            expected["capabilities"] = ["multiplayer.room.match"]
            if settings.get("persistScores") is True:
                expected["capabilities"].append("multiplayer.persistence.scores")
            if not set(expected["capabilities"]).issubset(m["capabilities"]):
                raise ValueError
        if (
            any(body[k] != v for k, v in expected.items())
            or doc_hash(body) != envelope["resultDigest"]
            or not body["runId"]
        ):
            raise ValueError
        checks = body["checks"]
        game = profile.build_check == "gameBuild"
        plugin_id = profile.plugin_id
        assigned = m.get("marketplaceProductId")
        if profile.assign_product:
            if (
                not isinstance(assigned, str)
                or not re.fullmatch(STUDIO_PRODUCT_ID, assigned)
                or body.get("marketplaceProductId") != assigned
                or doc_hash(m) != s["manifestDigest"]
            ):
                raise ValueError
            plugin_id = assigned
        elif assigned is not None or "marketplaceProductId" in body:
            raise ValueError
        if multiplayer and (
            body["dependencyLockDigest"] != data["multiplayerLock"]
            or checks.get("multiplayerBuild") != body["status"]
            or checks.get("hostPreview") != "pending"
        ):
            raise ValueError
        if game:
            consumer = GameConsumer.model_validate(data["gameConsumer"])
            if (
                doc_hash(body["pins"]) != consumer.pinsDigest
                or body["profileImplementationDigest"] != consumer.profileImplementationDigest
                or body["dependencyLockDigest"] != consumer.dependencyLockDigest
                or checks.get("hostPreview") != "pending"
                or "greetingBuild" in checks
                or checks.get(consumer.buildCheck) != body["status"]
            ):
                raise ValueError
        if any(
            checks.get(k) != "passed" for k in ("studioSeal", "sourceInventory", "pinnedPolicy")
        ):
            raise ValueError
        if body["status"] == "rejected" and "candidate" not in body and body["diagnostics"]:
            return {
                "status": "rejected",
                "diagnostics": [
                    {"message": str(d["message"])[:512]} for d in body["diagnostics"][:10]
                ],
            }
        c = body["candidate"]
        files = c["inventory"]["files"]
        if multiplayer:
            if (
                c["multiplayerProfile"] != data["projectType"]
                or c["version"] != settings["version"]
                or any(checks.get(f"G-MP-{n:02}") != "passed" for n in range(1, 6))
                or checks.get("G-MP-06") != "pending"
                or len(files) != 2
                or files[1]["path"] != "rules.bundle.mjs"
                or files[1]["digest"] != c["rulesArtifactDigest"]
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", c["rulesArtifactDigest"])
                or type(files[1]["bytes"]) is not int
                or not 0 < files[1]["bytes"] == c["rulesByteLength"] <= 524288
                or type(files[0]["bytes"]) is not int
                or not 0 < files[0]["bytes"] <= 32768
            ):
                raise ValueError
        if game:
            policy = data["authorReferences"]["hostPolicy"]
            if (
                policy["sourcePin"] != m["hostPolicy"]
                or policy["authorFields"]["pluginId"] != profile.plugin_id
                or c["inventory"].get("type") != "forge.validator.output-inventory.v1"
                or c["inventory"].get("schemaVersion") != "1.0"
                or len(files) != 1
                or type(files[0]["bytes"]) is not int
                or not 0 < files[0]["bytes"] <= min(32768, policy["authorFields"]["maxEntryBytes"])
            ):
                raise ValueError
        if (
            body["status"] != "passed"
            or body["diagnostics"]
            or checks.get(profile.build_check) != "passed"
            or c["pluginId"] != (plugin_id or os.environ["FORGE_STUDIO_PLUGIN_ID"])
            or c["entry"] != "index.html"
            or c["mediaType"] != "text/html; charset=utf-8"
            or len(files) != (2 if multiplayer else 1)
            or files[0]["path"] != c["entry"]
            or files[0]["digest"] != c["artifactDigest"]
            or not re.fullmatch(r"sha256:[0-9a-f]{64}", c["artifactDigest"])
            or doc_hash(c["inventory"]) != c["inventoryDigest"]
        ):
            raise ValueError
        return {"status": "passed", "artifactDigest": c["artifactDigest"], "diagnostics": []}
    except (InvalidSignature, KeyError, ValueError, IndexError, TypeError) as exc:
        raise fail(503, "invalid_validation_evidence") from exc


def dispatch(db: StateDB, row: Doc) -> None:
    job_id = row["job"]
    binding, until = studio.authorized(db, row["member"], job_id, "submit")
    with db.transaction():
        studio.fence(db, row["member"], binding, until)
        data = studio.load(db, job_id)
        if data["job"]["currentSubmissionId"] != row["submission"]:
            raise fail(409, "stale_submission")
        if data["job"]["state"] in {"submitted", "validation_unavailable"}:
            data["job"]["state"] = "validating"
            studio.save(db, data)
    response = host.post_json(
        host.origin("FORGE_VALIDATOR_ORIGIN") + "/v1/validate",
        "FORGE_VALIDATOR_TOKEN",
        delivery(data),
    )
    result = verify(data, response)
    binding, until = studio.authorized(db, row["member"], job_id, "submit")
    with db.transaction():
        studio.fence(db, row["member"], binding, until)
        data = studio.load(db, job_id)
        if data["job"]["currentSubmissionId"] != row["submission"]:
            raise fail(409, "stale_submission")
        if "validationEnvelope" in data and data["validationEnvelope"] != response:
            raise fail(409, "conflicting_validation")
        data["validation"], data["validationEnvelope"] = result, response
        data["job"]["state"] = (
            "preview_requested" if result["status"] == "passed" else "validation_rejected"
        )
        studio.save(db, data)
        db.execute("UPDATE studio_outbox SET complete=1 WHERE submission=?", (row["submission"],))


def tick() -> None:
    if not flags.is_enabled("creator_studio"):
        return
    db = get_state_db()
    now = int(time.time())
    rows = db.query_all(
        """SELECT o.job,o.submission,j.member FROM studio_outbox o
        JOIN studio_jobs j ON j.id=o.job WHERE o.complete=0 AND o.next_try<=?
        ORDER BY o.next_try LIMIT 8""",
        (now,),
    )
    for row in rows:
        claimed = db.execute(
            """UPDATE studio_outbox SET next_try=? WHERE submission=?
                             AND complete=0 AND next_try<=?""",
            (now + 60, row["submission"], now),
        )
        if not claimed.rowcount:
            continue
        try:
            dispatch(db, row)
        except ApiError:
            with db.transaction():
                data = studio.load(db, row["job"])
                if data["job"]["state"] in {"validating", "submitted"}:
                    data["job"]["state"] = "validation_unavailable"
                    studio.save(db, data)


async def run() -> None:
    while True:
        await asyncio.sleep(5)
        try:
            await asyncio.to_thread(tick)
        except Exception:
            log.warning("Studio validation dispatcher unavailable")
