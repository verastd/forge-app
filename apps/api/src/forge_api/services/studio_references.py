"""Resolve author-readable project references against an authorized job's signed pins."""

import json
import os
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from forge_api.services import studio
from forge_api.services.errors import ApiError
from forge_api.services.state import StateDB
from forge_api.services.studio_contract import (
    Doc,
    Pin,
    Wire,
    canonical,
    check_edit,
    doc_hash,
    fail,
    inventory,
    validate_path,
)

Section = Literal["context", "template", "validationProfile", "sdk", "assetRights", "hostPolicy"]


class ReferenceRequest(Wire):
    jobId: Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
    section: Section


class AuthorFields(BaseModel):
    # The reviewed bundle includes private implementation references alongside author data.
    model_config = ConfigDict(strict=True, extra="ignore")


class FilePolicy(AuthorFields):
    extensions: list[str]
    requiredPaths: list[str]
    writeRoots: list[str]


class Context(AuthorFields):
    experience: str
    viewId: str
    handshake: list[str]
    interaction: str
    capabilities: list[str]


class Template(AuthorFields):
    source: dict[str, str]
    filePolicy: FilePolicy
    acceptance: list[str]


class ValidationProfile(AuthorFields):
    acceptance: list[str]
    capabilities: list[str]
    entry: str
    filePolicy: FilePolicy
    hostProtocol: str
    sdk: str
    style: str


class Package(AuthorFields):
    name: str
    version: str
    integrity: str


class Sdk(AuthorFields):
    package: Package


class AssetRights(AuthorFields):
    scope: str
    sourceGrant: str
    templateSourceFiles: dict[str, str]
    externalAssets: list[str]


class HostPolicy(AuthorFields):
    pluginId: str
    entry: str
    maxEntryBytes: int
    mediaType: str
    capabilities: list[str]
    sandbox: list[str]
    hostCore: Package


_VIEWS: dict[Section, type[AuthorFields]] = {
    "context": Context,
    "template": Template,
    "validationProfile": ValidationProfile,
    "sdk": Sdk,
    "assetRights": AssetRights,
    "hostPolicy": HostPolicy,
}
_MAX_BUNDLE = 1024 * 1024


def read_reference(db: StateDB, member: str, request: ReferenceRequest) -> Doc:
    def resolve(data: Doc) -> Doc:
        manifest = data["signedManifest"]["manifest"]
        section = request.section
        try:
            # Only the operator selects this local file. The caller selects an enum, never a path.
            with Path(os.environ["FORGE_STUDIO_CREATOR_REFERENCES"]).open("rb") as stream:
                raw = stream.read(_MAX_BUNDLE + 1)
            if len(raw) > _MAX_BUNDLE:
                raise ValueError
            record = json.loads(raw)["resources"][section]
            document = record["document"]
            pin = Pin(id=record["id"], revisionId=record["revisionId"], digest=doc_hash(document))
            if pin.model_dump() != manifest[section]:
                raise ValueError
            view = _VIEWS[section].model_validate(document)
            if isinstance(view, Template):
                inventory(view.source, manifest["limits"])
                for path in view.source:
                    validate_path(path)
                    check_edit(path, manifest["filePolicy"], view.source)
            visible = view.model_dump()
            if len(canonical(visible)) > min(32768, manifest["limits"]["maxReadBytes"]):
                raise ValueError
        except (ApiError, KeyError, OSError, ValueError, TypeError, RecursionError) as exc:
            raise fail(503, "project_reference_unavailable") from exc
        return {"section": section, "sourcePin": pin.model_dump(), "authorFields": visible}

    return studio.change(db, member, request.jobId, "context", resolve)
