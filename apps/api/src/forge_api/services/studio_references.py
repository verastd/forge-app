"""Resolve author-readable project references against an authorized job's signed pins."""

import json
import os
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from forge_api.services.errors import ApiError
from forge_api.services.studio_contract import (
    PROJECT_TYPES,
    Doc,
    Pin,
    ProjectType,
    Starter,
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


class GameContext(AuthorFields):
    runtime: str
    input: list[str]
    capabilities: list[str]


class GameSDK(AuthorFields):
    protocol: str
    viewId: str
    externalLibraries: list[str]


class SourceFile(AuthorFields):
    path: str
    bytes: int
    digest: str


class GameAssets(AuthorFields):
    starterSource: list[SourceFile]
    externalAssets: list[str]


class Range(AuthorFields):
    minimum: int
    maximum: int | str


class SignalSequence(AuthorFields):
    choices: list[str]
    minItems: int
    maxItems: int


class GameRules(AuthorFields):
    sequence: SignalSequence
    pointsPerHit: Range
    targetScore: Range
    maxSourceBytes: int


class GameProfile(AuthorFields):
    acceptance: list[str]
    capabilities: list[str]
    entry: str
    filePolicy: FilePolicy
    hostProtocol: str
    rules: GameRules


class GameHost(AuthorFields):
    pluginId: str
    entry: str
    maxEntryBytes: int
    capabilities: list[str]
    sandbox: list[str]


_GAME_VIEWS: dict[Section, type[AuthorFields]] = {
    "context": GameContext,
    "template": Template,
    "validationProfile": GameProfile,
    "sdk": GameSDK,
    "assetRights": GameAssets,
    "hostPolicy": GameHost,
}
_MAX_BUNDLE = 1024 * 1024


def load_resources(profile: ProjectType) -> Doc:
    try:
        with Path(os.environ[profile.references_env]).open("rb") as stream:
            raw = stream.read(_MAX_BUNDLE + 1)
        if len(raw) > _MAX_BUNDLE:
            raise ValueError
        resources: Doc = json.loads(raw)["resources"]
        return resources
    except (KeyError, OSError, ValueError, TypeError, RecursionError) as exc:
        raise fail(503, "project_reference_unavailable") from exc


def author_reference(
    resources: Doc,
    section: Section,
    expected_pin: Doc,
    model: type[AuthorFields],
    file_policy: Doc,
    limits: Doc,
) -> Doc:
    try:
        record = resources[section]
        document = record["document"]
        pin = Pin(id=record["id"], revisionId=record["revisionId"], digest=doc_hash(document))
        if pin.model_dump() != expected_pin:
            raise ValueError
        view = model.model_validate(document)
        if isinstance(view, Template):
            inventory(view.source, limits)
            for path in view.source:
                validate_path(path)
                check_edit(path, file_policy, view.source)
        visible = view.model_dump()
        if len(canonical(visible)) > min(32768, limits.get("maxReadBytes", 32768)):
            raise ValueError
        return {"section": section, "sourcePin": pin.model_dump(), "authorFields": visible}
    except (ApiError, KeyError, ValueError, TypeError, RecursionError) as exc:
        raise fail(503, "project_reference_unavailable") from exc


def game_references(starter: Starter, profile: ProjectType) -> Doc:
    """Keep the verified author views with the private job across package replacements."""
    resources = load_resources(profile)
    package = starter.model_dump()
    policy = {k: package[k] for k in ("writeRoots", "extensions", "requiredPaths")}
    result: Doc = {
        section: author_reference(resources, section, package[section], model, policy, {})
        for section, model in _GAME_VIEWS.items()
    }
    template = result["template"]["authorFields"]
    if template != {
        "source": starter.source,
        "filePolicy": policy,
        "acceptance": starter.acceptance,
    }:
        raise fail(503, "project_reference_unavailable")
    return result


def read_reference(data: Doc, section: Section) -> Doc:
    manifest = data["signedManifest"]["manifest"]
    if "authorReferences" in data:
        saved: Doc = data["authorReferences"][section]
        if saved["sourcePin"] != manifest[section]:
            raise fail(503, "project_reference_unavailable")
        return saved
    profile = PROJECT_TYPES[data.get("projectType", "greeting")]
    return author_reference(
        load_resources(profile),
        section,
        manifest[section],
        _VIEWS[section],
        manifest["filePolicy"],
        manifest["limits"],
    )
