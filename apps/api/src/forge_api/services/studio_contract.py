"""Canonical bytes, bounded source and signed intake records for the private Studio."""

import base64
import hashlib
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal, NamedTuple
from uuid import uuid4

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from forge_api.services.errors import ApiError

Doc = dict[str, Any]
Ref = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")]
Digest = Annotated[str, Field(pattern=r"^sha256:[0-9a-f]{64}$")]
STUDIO_PRODUCT_ID = r"^studio-[0-9a-f]{32}$"
PATH = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*(?:/[A-Za-z0-9][A-Za-z0-9._-]*)*")
DEVICE = re.compile(r"(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?")


def fail(status: int, error: str) -> ApiError:
    return ApiError(status, {"error": error}, headers={"Cache-Control": "no-store"})


class Wire(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Pin(Wire):
    id: Ref
    revisionId: Ref
    digest: Digest


class ProjectPins(Wire):
    template: Pin
    validationProfile: Pin


class GameConsumer(Wire):
    buildCheck: Literal["gameBuild"]
    pinsDigest: Digest
    profileImplementationDigest: Digest
    dependencyLockDigest: Digest


class ProjectType(NamedTuple):
    label: str
    starter_env: str
    references_env: str
    release: ProjectPins | Literal["installed-greeting", "installed-browser-game"] | None
    build_check: str
    plugin_id: str | None = None
    assign_product: bool = False


MP_PROFILES = {
    "mp-turn-table-v1": (8, [0, 1], "Turn-based table"),
    "mp-realtime-arena-v1": (16, [10, 20], "Real-time arena"),
    "mp-social-stage-v1": (32, [0, 1, 5], "Social stage"),
}

# Promote a type only after its package, validator and host preview work together.
PROJECT_TYPES = {
    **{
        name: ProjectType(
            label,
            "FORGE_STUDIO_MULTIPLAYER_CATALOG",
            "FORGE_STUDIO_MULTIPLAYER_CATALOG",
            "installed-browser-game",
            "multiplayerBuild",
            name,
            assign_product=True,
        )
        for name, (_, _, label) in MP_PROFILES.items()
    },
    "greeting": ProjectType(
        "Parcel greeting",
        "FORGE_STUDIO_STARTER",
        "FORGE_STUDIO_CREATOR_REFERENCES",
        "installed-greeting",
        "greetingBuild",
    ),
    "signal-run": ProjectType(
        "Signal Run",
        "FORGE_STUDIO_SIGNAL_RUN_STARTER",
        "FORGE_STUDIO_SIGNAL_RUN_REFERENCES",
        None,
        "gameBuild",
        "signal-run",
    ),
    "browser-game": ProjectType(
        "Browser game",
        "FORGE_STUDIO_SIGNAL_RUN_STARTER",
        "FORGE_STUDIO_SIGNAL_RUN_REFERENCES",
        "installed-browser-game",
        "gameBuild",
        "signal-run",
        assign_product=True,
    ),
}


class Starter(Wire):
    """Installed privately by the operator for the selected parcel and validated SDK."""

    propertyId: Ref
    sdk: Pin
    template: Pin
    context: Pin
    assetRights: Pin
    validationProfile: Pin
    hostPolicy: Pin
    acceptance: list[Annotated[str, Field(min_length=1, max_length=512)]] = Field(
        min_length=1, max_length=32
    )
    source: dict[str, str]
    requiredPaths: list[str] = Field(min_length=1, max_length=50)
    writeRoots: list[str] = Field(min_length=1, max_length=50)
    extensions: list[str] = Field(min_length=1, max_length=50)


class DraftState(Wire):
    """The exact working tree the caller observed before an edit or seal."""

    jobId: Ref
    submissionId: Ref
    manifestDigest: Digest
    expectedBaseRevisionId: Ref
    expectedDraftRevision: int = Field(ge=1, le=9007199254740991)
    expectedInventoryDigest: Digest


class Finalize(DraftState):
    type: Literal["forge.creator.finalize.v1"]
    schemaVersion: Literal["1.0"]
    idempotencyKey: Ref


def canonical(value: object) -> bytes:
    try:
        return json.dumps(
            value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
    except (ValueError, UnicodeError) as exc:
        raise fail(422, "invalid_text") from exc


def digest(raw: bytes) -> str:
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def doc_hash(value: object) -> str:
    return digest(canonical(value))


def new_id() -> str:
    return uuid4().hex


def timestamp() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def env_key(name: str) -> bytes:
    try:
        raw = base64.b64decode(os.environ[name], validate=True)
        if len(raw) != 32:
            raise ValueError
        return raw
    except (KeyError, ValueError) as exc:
        raise fail(503, "studio_key_unavailable") from exc


def pack(job: str, data: Doc) -> bytes:
    nonce = os.urandom(12)
    cipher = AESGCM(env_key("FORGE_STUDIO_STORAGE_KEY"))
    return nonce + cipher.encrypt(nonce, canonical(data), job.encode())


def unpack(job: str, raw: bytes) -> Doc:
    cipher = AESGCM(env_key("FORGE_STUDIO_STORAGE_KEY"))
    out: Doc = json.loads(cipher.decrypt(raw[:12], raw[12:], job.encode()))
    return out


def signed(name: str, body: Doc) -> Doc:
    key = Ed25519PrivateKey.from_private_bytes(env_key("FORGE_STUDIO_SIGNING_KEY"))
    key_id = os.environ.get("FORGE_STUDIO_KEY_ID", "")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", key_id):
        raise fail(503, "studio_key_unavailable")
    body = {**body, "issuer": "forge-app", "keyId": key_id}
    raw = canonical(body)
    sig = base64.urlsafe_b64encode(key.sign(raw)).rstrip(b"=").decode()
    return {name: body, name + "Digest": digest(raw), "signature": sig}


def inventory(source: dict[str, str], limits: Doc | None = None) -> Doc:
    limits = limits or {}
    max_file = min(49152, limits.get("maxFileBytes", 49152))
    max_total = min(524288, limits.get("maxSubmissionBytes", 524288))
    if len(source) > min(50, limits.get("maxFiles", 50)):
        raise fail(413, "source_limit")
    files = []
    total = 0
    for path, text in sorted(source.items()):
        try:
            raw = text.encode("utf-8")
        except UnicodeError as exc:
            raise fail(422, "invalid_text") from exc
        if "\x00" in text:
            raise fail(422, "invalid_text")
        total += len(raw)
        if len(raw) > max_file or total > max_total:
            raise fail(413, "source_limit")
        files.append({"path": path, "bytes": len(raw), "digest": digest(raw)})
    return {"type": "forge.creator.inventory.v1", "schemaVersion": "1.0", "files": files}


def validate_path(path: str) -> None:
    if (
        len(path) > 240
        or not PATH.fullmatch(path)
        or any(part.endswith(".") or DEVICE.fullmatch(part) for part in path.split("/"))
    ):
        raise fail(422, "invalid_path")


def check_edit(path: str, policy: Doc, existing: dict[str, str]) -> None:
    validate_path(path)
    if not any(path.startswith(root + "/") for root in policy["writeRoots"]) or (
        Path(path).suffix not in policy["extensions"]
    ):
        raise fail(422, "path_outside_policy")
    folded = path.lower()
    for other in existing:
        key = other.lower()
        if other != path and (
            key == folded or key.startswith(folded + "/") or folded.startswith(key + "/")
        ):
            raise fail(422, "invalid_path")


def starter_for(property_id: str, project_type: ProjectType) -> Starter:
    try:
        starter_file = Path(os.environ[project_type.starter_env])
        starter = Starter.model_validate_json(starter_file.read_bytes())
        if starter.propertyId != property_id:
            raise fail(403, "property_outside_pilot")
        release = project_type.release
        if isinstance(release, ProjectPins) and (
            starter.template != release.template
            or starter.validationProfile != release.validationProfile
        ):
            raise ValueError
        game_template = starter.template.id == "forge.signal-run.template"
        game_profile = starter.validationProfile.id == "forge.browser.signal-run"
        if game_template != game_profile or game_profile != (
            project_type.plugin_id == "signal-run"
        ):
            raise ValueError
        for root in starter.writeRoots:
            validate_path(root)
        if not set(starter.extensions) <= {".js", ".css", ".json", ".html", ".ts", ".txt", ".md"}:
            raise ValueError
        if not set(starter.requiredPaths) <= starter.source.keys():
            raise ValueError
        inventory(starter.source)
        for path in starter.source:
            validate_path(path)
        return starter
    except (ValueError, ValidationError, OSError, KeyError) as exc:
        raise fail(503, "starter_unavailable") from exc


def starter_base(starter: Starter) -> Doc:
    return {
        "kind": "starter",
        "revisionId": starter.template.revisionId,
        "inventoryDigest": doc_hash(inventory(starter.source)),
    }


VALIDATION_PINS = (
    "sdk",
    "template",
    "hostPolicy",
    "context",
    "assetRights",
    "validationProfile",
    "base",
)


def game_consumer(starter: Starter) -> GameConsumer:
    """Read the independently supplied expectations for this worker package."""
    try:
        with Path(os.environ["FORGE_STUDIO_SIGNAL_RUN_CONSUMER"]).open("rb") as stream:
            raw = stream.read(16385)
        if len(raw) > 16384:
            raise ValueError
        consumer = GameConsumer.model_validate_json(raw)
        pins = starter.model_dump(include=set(VALIDATION_PINS))
        pins["base"] = starter_base(starter)
        if (
            consumer.pinsDigest != doc_hash(pins)
            or consumer.profileImplementationDigest != starter.validationProfile.digest
        ):
            raise ValueError
        return consumer
    except (OSError, ValueError, KeyError) as exc:
        raise fail(503, "game_package_unavailable") from exc


def start_job(
    starter: Starter,
    actor: str,
    tenant: str,
    epoch: str,
    brief: str,
    *,
    project_id: str,
    product_id: str | None,
) -> Doc:
    pins = starter.model_dump(
        include={
            "sdk",
            "template",
            "context",
            "assetRights",
            "validationProfile",
            "hostPolicy",
            "acceptance",
        }
    )
    job_id, submission_id = new_id(), new_id()
    now = timestamp()
    manifest = signed(
        "manifest",
        {
            "type": "forge.creator.manifest.v1",
            "schemaVersion": "1.0",
            **pins,
            "issuedAt": now,
            "tenantId": tenant,
            "projectId": project_id,
            **({"marketplaceProductId": product_id} if product_id is not None else {}),
            "jobId": job_id,
            "propertyId": starter.propertyId,
            "ownershipEpoch": epoch,
            "brief": brief,
            "base": starter_base(starter),
            "filePolicy": {
                "writeRoots": sorted(set(starter.writeRoots)),
                "extensions": sorted(set(starter.extensions)),
                "requiredPaths": sorted(set(starter.requiredPaths)),
            },
            "capabilities": (
                ["multiplayer.room.match", "multiplayer.persistence.scores"]
                if starter.validationProfile.id in MP_PROFILES
                else []
            ),
            "limits": {
                "maxFileBytes": 49152,
                "maxFiles": 50,
                "maxSubmissionBytes": 524288,
                "maxReadBytes": 32768,
            },
        },
    )
    job = {
        "type": "forge.creator.job.v1",
        "schemaVersion": "1.0",
        "tenantId": tenant,
        "projectId": project_id,
        "jobId": job_id,
        "propertyId": starter.propertyId,
        "ownershipEpoch": epoch,
        "createdBy": actor,
        "createdAt": now,
        "state": "drafting",
        "stateRevision": 1,
        "manifestDigest": manifest["manifestDigest"],
        "currentSubmissionId": submission_id,
    }
    return {"job": job, "signedManifest": manifest, "source": starter.source, "draftRevision": 1}


def check_draft(data: Doc, request: DraftState, inv: Doc) -> None:
    job = data["job"]
    manifest = data["signedManifest"]["manifest"]
    if (
        request.jobId != job["jobId"]
        or request.submissionId != job["currentSubmissionId"]
        or request.manifestDigest != job["manifestDigest"]
        or request.expectedBaseRevisionId != manifest["base"]["revisionId"]
        or request.expectedDraftRevision != data["draftRevision"]
        or request.expectedInventoryDigest != doc_hash(inv)
    ):
        raise fail(409, "stale_submission")


def seal(
    data: Doc, request: Finalize, actor: str, channel: Literal["studio", "mcp"] = "studio"
) -> Doc:
    job = data["job"]
    manifest = data["signedManifest"]["manifest"]
    inv = inventory(data["source"], manifest["limits"])
    check_draft(data, request, inv)
    if not set(manifest["filePolicy"]["requiredPaths"]) <= data["source"].keys():
        raise fail(422, "missing_deliverables")
    submission = {
        "type": "forge.creator.submission.v1",
        "schemaVersion": "1.0",
        **{k: job[k] for k in ("tenantId", "projectId", "jobId", "manifestDigest")},
        "baseRevisionId": request.expectedBaseRevisionId,
        "inventoryDigest": request.expectedInventoryDigest,
    }
    return signed(
        "receipt",
        {
            "type": "forge.creator.receipt.v1",
            "schemaVersion": "1.0",
            "sealedAt": timestamp(),
            "receiptId": new_id(),
            "submissionId": request.submissionId,
            "sealedDraftRevision": request.expectedDraftRevision,
            "submittedBy": actor,
            "channel": channel,
            **(
                {"parentSubmissionId": data["parentSubmissionId"]}
                if "parentSubmissionId" in data
                else {}
            ),
            "propertyId": job["propertyId"],
            "ownershipEpoch": job["ownershipEpoch"],
            "submission": submission,
            "submissionDigest": doc_hash(submission),
            "fileCount": len(inv["files"]),
            "totalBytes": sum(f["bytes"] for f in inv["files"]),
            "validationProfileDigest": manifest["validationProfile"]["digest"],
        },
    )
