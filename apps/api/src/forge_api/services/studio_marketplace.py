"""Prepare and persist a private review draft on the protected Marketplace host."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services.errors import ApiError
from forge_api.services.state import StateDB
from forge_api.services.studio_contract import Digest, Doc, Ref, Wire, fail
from forge_api.services.studio_references import read_reference

CALLBACK = "/api/forge/studio/marketplace-draft"
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class Listing(Wire):
    title: Annotated[Text, Field(max_length=80)]
    summary: Annotated[Text, Field(max_length=280)]
    version: str = Field(
        pattern=r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$", max_length=32
    )
    audience: Literal["private_review"]
    assetUse: Annotated[Text, Field(max_length=280)]
    ownership: Annotated[Text, Field(max_length=280)]
    license: Annotated[Text, Field(max_length=40)]
    price: Literal["free"]
    additionalCost: Literal["none"]
    dataAccess: Literal["none"]


class Prepare(Wire):
    action: Literal["prepare"]
    submissionId: Ref
    artifactDigest: Digest


class Create(Wire):
    action: Literal["create"]
    submissionId: Ref
    artifactDigest: Digest
    requestId: str = Field(pattern=r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
    listing: Listing


def saved_receipt(answer: Doc, candidate: Doc) -> Doc:
    try:
        draft_id = answer["draftId"]
        if (
            type(answer["schemaVersion"]) is not int
            or answer["schemaVersion"] != 1
            or answer["state"] != "private_draft"
            or not isinstance(draft_id, str)
            or str(UUID(draft_id)) != draft_id
            or any(answer[k] != v for k, v in candidate.items())
        ):
            raise ValueError
        host.parse_time(answer["createdAt"])
        listing = Listing.model_validate(answer["listing"])
    except (ValueError, TypeError, KeyError) as exc:
        raise fail(503, "marketplace_draft_unavailable") from exc
    return {
        "state": "private_draft",
        "draftId": draft_id,
        "createdAt": answer["createdAt"],
        "listing": listing.model_dump(),
    }


def review_draft(db: StateDB, member: str, job_id: str, body: Prepare | Create) -> Doc:
    if not host.marketplace_drafts_enabled():
        raise fail(404, "marketplace_draft_unavailable")
    binding, until = studio.authorized(db, member, job_id, "draft")
    data = studio.load(db, job_id)
    if data.get("projectType") != "signal-run":
        raise fail(404, "marketplace_draft_unavailable")
    studio.check_preview_target(data, body.submissionId, body.artifactDigest)
    validation = data["validationEnvelope"]
    result = validation["result"]
    if result["submittedBy"] != member:
        raise fail(403, "creator_submission_required")
    release = host.release_state(binding, data)
    if release["state"] == "unplayed":
        raise fail(409, "play_required")
    if not release.get("marketplaceDraftAvailable"):
        raise fail(503, "marketplace_draft_unavailable")
    manifest = data["signedManifest"]["manifest"]
    coordinates = {
        "projectId": manifest["projectId"],
        "jobId": job_id,
        "submissionId": body.submissionId,
        "artifactDigest": body.artifactDigest,
        "resultDigest": validation["resultDigest"],
    }
    candidate = {**coordinates, "checks": result["checks"], "capabilities": result["capabilities"]}
    info = {
        **candidate,
        "playbackState": release["state"],
        "acceptance": manifest["acceptance"],
        "assetRights": read_reference(data, "assetRights"),
    }
    request: Doc = {
        **coordinates,
        "schemaVersion": 1,
        "action": "read",
        "subjectRef": binding["subjectRef"],
        "propertyRef": binding["propertyRef"],
        "expectedEpoch": binding["ownerEpoch"],
        "publisherRef": member,
    }
    if isinstance(body, Create):
        request.update(action="create", requestId=body.requestId, listing=body.listing.model_dump())

    def check_current() -> None:
        with db.transaction():
            studio.fence(db, member, binding, until)
            if studio.load(db, job_id)["job"]["currentSubmissionId"] != body.submissionId:
                raise fail(409, "stale_submission")

    check_current()
    try:
        answer = host.call(CALLBACK, request)
    except ApiError as exc:
        if not isinstance(body, Prepare) or exc.payload.get("error") != "marketplace_draft_missing":
            raise
        check_current()
        return {
            **info,
            "state": "prefill",
            "listing": {
                "title": "Signal Run",
                "summary": manifest["brief"][:280],
                "version": "0.1.0",
                "audience": "private_review",
                "assetUse": "",
                "ownership": "",
                "license": "",
                "price": "free",
                "additionalCost": "none",
                "dataAccess": "none",
            },
        }
    check_current()
    saved = saved_receipt(answer, candidate)
    if isinstance(body, Create) and saved["listing"] != body.listing.model_dump():
        raise fail(409, "marketplace_draft_conflict")
    return {**info, **saved}
