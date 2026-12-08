"""Manage a creator's exact saved candidate and its host-owned private review."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StringConstraints

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services import studio_release_dispatch as dispatch
from forge_api.services.errors import ApiError
from forge_api.services.state import StateDB
from forge_api.services.studio_contract import Digest, Doc, Ref, Wire, doc_hash, fail, pack
from forge_api.services.studio_references import read_reference
from forge_api.services.studio_validation import verify

CALLBACK = "/api/forge/studio/marketplace-draft"
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Uuid = Annotated[str, Field(pattern=r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")]
Revision = Annotated[int, Field(ge=0, le=2**53 - 1)]
PluginId = Annotated[str, Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=64)]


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


class Candidate(Wire):
    submissionId: Ref
    artifactDigest: Digest


def require_marketplace_candidate(data: Doc, body: Candidate, member: str) -> Doc:
    """Bind the authenticated creator to a signed, single-entry browser build."""
    studio.check_preview_target(data, body.submissionId, body.artifactDigest)
    validation = data["validationEnvelope"]
    result = validation["result"]
    if result["submittedBy"] != member:
        raise fail(403, "creator_submission_required")
    # Signal Run was already verified by check_preview_target. Other profiles use
    # the same signed validation path before accepting their output for distribution.
    if data.get("projectType") != "signal-run":
        verdict = verify(data, validation)
        if verdict["status"] != "passed" or verdict["artifactDigest"] != body.artifactDigest:
            raise fail(409, "stale_submission")
    if (
        result["capabilities"]
        or not 0 < result["candidate"]["inventory"]["files"][0]["bytes"] <= 32768
    ):
        raise fail(422, "marketplace_candidate_unsupported")
    return validation


class Prepare(Candidate):
    action: Literal["prepare", "lookup_saved"]


class Create(Candidate):
    action: Literal["create"]
    requestId: Uuid
    listing: Listing


class ReviewStatus(Candidate):
    action: Literal["review_status"]
    draftId: Uuid


class ReviewChange(Candidate):
    action: Literal["submit_review", "withdraw_review"]
    draftId: Uuid
    requestId: Uuid
    expectedRevision: Revision


type DraftAction = Prepare | Create | ReviewStatus | ReviewChange


class ReviewReceipt(Wire):
    status: Literal[
        "private_draft",
        "submitted",
        "in_review",
        "changes_requested",
        "approved_private",
        "withdrawn",
    ]
    revision: Revision
    receiptId: Uuid | None
    updatedAt: str | None
    nextActor: Literal["creator", "reviewer"]
    reason: Annotated[Text, Field(max_length=500)] | None


class PrivateApproval(Wire):
    manifestDigest: Digest
    listingDigest: Digest
    claimReceiptId: Uuid
    publicationAuthorized: bool


def review_receipt(
    answer: Doc, coordinates: Doc, body: ReviewStatus | ReviewChange, manifest_digest: str
) -> Doc:
    exact = {**coordinates, "draftId": body.draftId}
    try:
        if (
            type(answer["schemaVersion"]) is not int
            or answer["schemaVersion"] != 1
            or any(answer[key] != value for key, value in exact.items())
        ):
            raise ValueError
        receipt = ReviewReceipt.model_validate({k: answer[k] for k in ReviewReceipt.model_fields})
        if receipt.updatedAt is not None:
            host.parse_time(receipt.updatedAt)
        draft = receipt.status == "private_draft"
        if (
            (receipt.revision == 0) != draft
            or (receipt.receiptId is None) != draft
            or (receipt.updatedAt is None) != draft
            or (receipt.reason is not None) != (receipt.status == "changes_requested")
            or (receipt.nextActor == "reviewer") != (receipt.status in ("submitted", "in_review"))
        ):
            raise ValueError
        if isinstance(body, ReviewChange):
            status = "submitted" if body.action == "submit_review" else "withdrawn"
            if receipt.status != status or receipt.revision != body.expectedRevision + 1:
                raise ValueError
        reviewed = {**exact, **receipt.model_dump()}
        if receipt.status == "approved_private":
            approval = PrivateApproval.model_validate(answer["privateApproval"])
            if (
                approval.publicationAuthorized
                or approval.manifestDigest != manifest_digest
                or approval.claimReceiptId == receipt.receiptId
                or receipt.revision < 3
            ):
                raise ValueError
            reviewed["privateApproval"] = approval.model_dump()
        elif "privateApproval" in answer:
            raise ValueError
    except (ValueError, KeyError, TypeError) as exc:
        raise fail(503, "marketplace_review_unavailable") from exc
    return reviewed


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


def review_draft(db: StateDB, member: str, job_id: str, body: DraftAction) -> Doc:
    if not host.marketplace_drafts_enabled():
        raise fail(404, "marketplace_draft_unavailable")
    reviews = host.marketplace_reviews_enabled()
    lifecycle = isinstance(body, (ReviewStatus, ReviewChange))
    if (lifecycle or body.action == "lookup_saved") and not reviews:
        raise fail(404, "marketplace_review_unavailable")
    binding, until = studio.authorized(db, member, job_id, "draft")
    historical = body.action in ("lookup_saved", "review_status", "withdraw_review")

    def selected_submission() -> Doc:
        current = studio.load(db, job_id)
        if current["job"]["currentSubmissionId"] == body.submissionId:
            return current
        if historical:
            return studio.archived_submission(db, job_id, body.submissionId)
        raise fail(409, "stale_submission")

    data = selected_submission()
    validation = require_marketplace_candidate(data, body, member)
    result = validation["result"]
    manifest = data["signedManifest"]["manifest"]
    coordinates = {
        "projectId": manifest["projectId"],
        "jobId": job_id,
        "submissionId": body.submissionId,
        "artifactDigest": body.artifactDigest,
        "resultDigest": validation["resultDigest"],
    }
    candidate = {**coordinates, "checks": result["checks"], "capabilities": result["capabilities"]}
    # The host authorizes these two actions against the saved receipt even during quarantine.
    info: Doc = {}
    if body.action not in ("review_status", "withdraw_review"):
        release = host.release_state(binding, data)
        if release["state"] == "unplayed":
            raise fail(409, "play_required")
        if not release.get("marketplaceDraftAvailable"):
            raise fail(503, "marketplace_draft_unavailable")
        if not lifecycle:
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
    if isinstance(body, (ReviewStatus, ReviewChange)):
        request.update(action=body.action, draftId=body.draftId)
        if isinstance(body, ReviewChange):
            request.update(requestId=body.requestId, expectedRevision=body.expectedRevision)

    def check_current(draft_id: str | None = None, listing_digest: str | None = None) -> None:
        with db.transaction():
            studio.fence(db, member, binding, until)
            current = selected_submission()
            if (
                current.get("validationEnvelope", {}).get("resultDigest")
                != validation["resultDigest"]
            ):
                raise fail(409, "stale_submission")
            if draft_id is None:
                return
            previous_id = current.get("marketplaceDraftId")
            previous_digest = current.get("marketplaceListingDigest")
            if previous_id not in (None, draft_id) or (
                listing_digest is not None and previous_digest not in (None, listing_digest)
            ):
                raise fail(503, "marketplace_review_unavailable")
            if previous_id == draft_id and (
                listing_digest is None or listing_digest == previous_digest
            ):
                return
            current["marketplaceDraftId"] = draft_id
            if listing_digest is not None:
                current["marketplaceListingDigest"] = listing_digest
            if studio.load(db, job_id)["job"]["currentSubmissionId"] == body.submissionId:
                studio.save(db, current)
            else:
                db.execute(
                    "UPDATE studio_attempts SET content=? WHERE job=? AND submission=?",
                    (pack(job_id, current), job_id, body.submissionId),
                )

    check_current()
    try:
        answer = host.call(CALLBACK, request)
    except ApiError as exc:
        if body.action != "prepare" or exc.payload.get("error") != "marketplace_draft_missing":
            raise
        check_current()
        return {
            **info,
            "state": "prefill",
            "listing": {
                "title": studio.project_info(job_id, data.get("projectType", "greeting"))["label"],
                "summary": manifest["brief"][:280],
                "version": "0.1.0",
                "audience": "private_review",
                "assetUse": "",
                "ownership": "",
                "license": "Multyverz free pilot, play only",
                "price": "free",
                "additionalCost": "none",
                "dataAccess": "none",
            },
        }
    if isinstance(body, (ReviewStatus, ReviewChange)):
        reviewed = review_receipt(answer, coordinates, body, result["manifestDigest"])
        with db.transaction():
            check_current(body.draftId, reviewed.get("privateApproval", {}).get("listingDigest"))
            if reviewed["status"] == "withdrawn":
                dispatch.withdraw(db, job_id, body.submissionId, body.draftId)
        if (
            reviewed["status"] == "approved_private"
            and host.marketplace_distribution_enabled()
            and studio.load(db, job_id)["job"]["currentSubmissionId"] == body.submissionId
        ):
            reviewed["distributionAvailable"] = True
        return reviewed
    saved = saved_receipt(answer, candidate)
    if isinstance(body, Create) and saved["listing"] != body.listing.model_dump():
        raise fail(409, "marketplace_draft_conflict")
    check_current(saved["draftId"], doc_hash(saved["listing"]))
    return {**info, **saved, **({"reviewEnabled": True} if reviews else {})}
