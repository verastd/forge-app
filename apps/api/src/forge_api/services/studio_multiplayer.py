"""Private multiplayer starter enrollment and draft-bound QuickJS simulation."""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from pydantic import Field

from forge_api.services import studio
from forge_api.services.state import StateDB
from forge_api.services.studio_contract import (
    MP_PROFILES,
    VALIDATION_PINS,
    Doc,
    DraftState,
    Ref,
    Starter,
    Wire,
    canonical,
    check_draft,
    digest,
    doc_hash,
    fail,
    inventory,
    starter_base,
)

MATCH = "multiplayer.room.match"
SCORES = "multiplayer.persistence.scores"


class Step(Wire):
    seat: int = Field(ge=0, le=7)
    seq: int | None = Field(default=None, ge=1, le=2147483647)
    intent: Doc


class Simulation(DraftState):
    seats: int = Field(ge=2, le=8)
    seed: Ref = Field(max_length=48)
    steps: list[Step] = Field(default_factory=list, max_length=200)


class Replay(Simulation):
    offset: int = Field(default=0, ge=0, le=199)


def enabled() -> bool:
    return os.environ.get("FORGE_STUDIO_MULTIPLAYER") == "1"


def engine() -> Path:
    root = Path(os.environ["FORGE_STUDIO_MULTIPLAYER_ENGINE"])
    if not root.is_absolute():
        raise ValueError
    return root


def installed(property_id: str, profile: str) -> tuple[Starter, Doc]:
    if not enabled():
        raise fail(503, "starter_unavailable")
    try:
        root = engine()
        raw = Path(os.environ["FORGE_STUDIO_MULTIPLAYER_CATALOG"]).read_bytes()
        if len(raw) > 256 * 1024:
            raise ValueError
        item = json.loads(raw)[profile]
        pins, docs = item["pins"], item["documents"]
        spec = docs["validationProfile"]
        maximum, ticks, _ = MP_PROFILES[profile]
        if (
            pins["validationProfile"]["id"] != profile
            or spec["profile"] != profile
            or spec["maxPlayers"] != maximum
            or spec["tickHz"] != ticks
            or doc_hash(pins) != item["pinsDigest"]
            or set(pins) != set(VALIDATION_PINS)
            or set(docs) != set(VALIDATION_PINS) - {"base"}
            or any(doc_hash(doc) != pins[key]["digest"] for key, doc in docs.items())
            or digest((root / "package-lock.json").read_text(encoding="utf-8").encode())
            != item["lock"]
            or spec["lock"] != item["lock"]
            or doc_hash(
                {
                    name: digest((root / name).read_text(encoding="utf-8").encode())
                    for name in (
                        "sandbox.mjs",
                        "contract.mjs",
                        "simulation.mjs",
                        "client.mjs",
                        "cli.mjs",
                    )
                }
            )
            != spec["implementation"]
        ):
            raise ValueError
        template = docs["template"]
        starter = Starter.model_validate(
            {
                "propertyId": property_id,
                **{key: pins[key] for key in docs},
                "source": template["source"],
                "acceptance": template["acceptance"],
                **template["filePolicy"],
            }
        )
        if starter_base(starter) != pins["base"]:
            raise ValueError
        references = {
            key: {"section": key, "sourcePin": pins[key], "authorFields": doc}
            for key, doc in docs.items()
        }
        return starter, {"authorReferences": references, "multiplayerLock": item["lock"]}
    except (OSError, KeyError, ValueError, TypeError, RecursionError) as exc:
        raise fail(503, "starter_unavailable") from exc


def runner(payload: Doc) -> Doc:
    try:
        node = shutil.which("node")
        if not node or not enabled():
            raise ValueError
        root = engine()
        response = subprocess.run(
            [node, str(root / "cli.mjs")],
            input=canonical(payload),
            capture_output=True,
            env={
                k: os.environ[k] for k in ("PATH", "SystemRoot", "TEMP", "TMP") if k in os.environ
            },
            cwd=root,
            check=False,
            timeout=10,
        )
        if len(response.stdout) > 300000:
            raise ValueError
        reply = json.loads(response.stdout)
        if not reply["ok"] or response.returncode:
            reason = reply.get("error", "")
            if re.fullmatch(r"G-MP-0[1-5] [^\n]{1,240}", reason):
                return {"passed": False, "seed": payload["seed"], "error": reason}
            raise ValueError
        result: Doc = reply["result"]
        return {**result, "passed": "error" not in result}
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as exc:
        raise fail(503, "multiplayer_runner_unavailable") from exc


def simulate(db: StateDB, member: str, request: Simulation) -> Doc:
    def snapshot(data: Doc) -> Doc:
        manifest = data["signedManifest"]["manifest"]
        check_draft(data, request, inventory(data["source"], manifest["limits"]))
        if data["job"]["state"] != "drafting":
            raise fail(409, "submission_sealed")
        profile = data.get("projectType", "")
        if profile not in MP_PROFILES:
            raise fail(422, "unsupported_project_type")
        starter, _ = installed(manifest["propertyId"], profile)
        if starter.validationProfile.model_dump() != manifest["validationProfile"]:
            raise fail(409, "project_profile_changed")
        return data

    data = studio.change(db, member, request.jobId, "draft", snapshot)
    manifest = data["signedManifest"]["manifest"]
    try:
        settings = json.loads(data["source"]["src/match.json"])
        version = settings["version"]
        actions = settings["actions"]
        canonical(settings)
        if (
            set(settings) - {"version", "actions", "persistScores"}
            or not isinstance(settings.get("persistScores", False), bool)
            or not isinstance(actions, list)
            or not re.fullmatch(r"(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}", version)
        ):
            raise ValueError
    except (ValueError, KeyError, TypeError, RecursionError) as exc:
        raise fail(422, "invalid_match_settings") from exc
    result = runner(
        {
            "mode": "inspect" if isinstance(request, Replay) else "simulate",
            "offset": getattr(request, "offset", 0),
            "profile": data["projectType"],
            "source": data["source"],
            "pluginId": manifest["marketplaceProductId"],
            "version": version,
            "capabilities": [MATCH, SCORES] if settings.get("persistScores") is True else [MATCH],
            "actions": actions,
            "seed": request.seed,
            "seats": request.seats,
            "steps": [step.model_dump(exclude_none=True) for step in request.steps],
        }
    )
    # Never hold SQLite across the sandbox call. Recheck title and the exact draft on return.
    studio.change(db, member, request.jobId, "draft", snapshot)
    return {**result, "inventoryDigest": request.expectedInventoryDigest}
