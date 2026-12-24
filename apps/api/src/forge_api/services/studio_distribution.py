"""Creator consent for a free listing on the existing Studio receipt."""

from typing import Literal

from pydantic import Field

from forge_api.services import studio
from forge_api.services import studio_host as host
from forge_api.services import studio_release_dispatch as dispatch
from forge_api.services.state import StateDB
from forge_api.services.studio_contract import (
    Digest,
    Doc,
    Ref,
    Wire,
    doc_hash,
    fail,
    signed,
    timestamp,
)
from forge_api.services.studio_marketplace import (
    CALLBACK,
    Candidate,
    PluginId,
    Revision,
    Uuid,
    require_marketplace_candidate,
    saved_receipt,
)


class DistributionTarget(Candidate):
    draftId: Uuid
    approvalReceiptId: Uuid
    expectedRevision: Revision


class DistributionStatus(DistributionTarget):
    action: Literal["distribution_status"]


class AuthorizeDistribution(DistributionTarget):
    action: Literal["authorize_free_distribution"]
    expectedScopeDigest: Digest
    requestId: Uuid


type DistributionAction = DistributionStatus | AuthorizeDistribution


class PublicationContext(Wire):
    schemaVersion: int = Field(ge=1, le=1)
    draftId: Uuid
    approvalReceiptId: Uuid
    revision: Revision
    projectId: Ref
    jobId: Ref
    submissionId: Ref
    publisherRef: Ref
    pluginId: PluginId
    version: str
    price: Literal["free"]
    artifactDigest: Digest
    studioManifestDigest: Digest
    privateListingDigest: Digest
    resultDigest: Digest
    sentinelPolicyVersion: Ref
    sentinelReview: Doc | None = None
    expiresAt: str
    publicationAuthorized: bool


def distribution_scope(context: PublicationContext, binding: Doc, listing: Doc, result: Doc) -> Doc:
    # The host and coordinator independently verify this exact canonical release manifest.
    output = result["candidate"]["inventory"]["files"][0]
    manifest = {
        "id": context.pluginId,
        "version": listing["version"],
        "entry": output["path"],
        "capabilities": result["capabilities"],
        "files": [
            {"path": output["path"], "size": output["bytes"], "sha256": output["digest"][7:]}
        ],
    }
    public_listing = {**listing, "audience": "public"}
    behavior = {"behavior": listing["summary"], "capabilities": result["capabilities"]}
    materials = {
        "approvalReceiptId": context.approvalReceiptId,
        "artifactDigest": context.artifactDigest,
        "privateListingDigest": context.privateListingDigest,
        "sentinelPolicyVersion": context.sentinelPolicyVersion,
        "publicListingDigest": doc_hash(public_listing),
        "releaseManifestDigest": doc_hash(manifest),
        "publicMediaDigests": [],
        "behaviorDigest": doc_hash(behavior),
    }
    staged = context.sentinelReview
    if staged is not None and (
        staged.get("scopeDigest") != doc_hash(materials) or staged.get("scope") != materials
    ):
        raise fail(409, "distribution_terms_changed")
    return {
        **context.model_dump(
            exclude={
                "expiresAt",
                "schemaVersion",
                "publicationAuthorized",
                "price",
                "sentinelReview",
            }
        ),
        "subjectRef": binding["subjectRef"],
        "propertyRef": binding["propertyRef"],
        "expectedEpoch": binding["ownerEpoch"],
        "audience": public_listing["audience"],
        "publicListing": public_listing,
        "declaredBehavior": behavior,
        **materials,
    }


def distribution(db: StateDB, member: str, job_id: str, body: DistributionAction) -> Doc:
    if not host.marketplace_distribution_enabled():
        raise fail(404, "distribution_unavailable")
    binding, until = studio.authorized(db, member, job_id, "draft")
    data = studio.load(db, job_id)
    validation = require_marketplace_candidate(data, body, member)
    result = validation["result"]
    manifest = data["signedManifest"]
    plugin_id = manifest["manifest"].get("marketplaceProductId", result["candidate"]["pluginId"])
    if data.get("marketplaceDraftId") != body.draftId:
        raise fail(409, "marketplace_review_changed")
    coordinates = {
        "projectId": result["projectId"],
        "jobId": job_id,
        "submissionId": body.submissionId,
        "artifactDigest": body.artifactDigest,
        "resultDigest": validation["resultDigest"],
    }
    base = {
        **coordinates,
        "schemaVersion": 1,
        "publisherRef": member,
        "subjectRef": binding["subjectRef"],
        "propertyRef": binding["propertyRef"],
        "expectedEpoch": binding["ownerEpoch"],
    }
    candidate = {**coordinates, "checks": result["checks"], "capabilities": result["capabilities"]}
    saved = saved_receipt(host.call(CALLBACK, {**base, "action": "read"}), candidate)
    listing = saved["listing"]
    expected = {
        **coordinates,
        "draftId": body.draftId,
        "approvalReceiptId": body.approvalReceiptId,
        "revision": body.expectedRevision,
        "publisherRef": member,
        "pluginId": plugin_id,
        "studioManifestDigest": result["manifestDigest"],
        "privateListingDigest": doc_hash(listing),
        "version": listing["version"],
    }
    raw = host.call(
        CALLBACK,
        {
            **base,
            "action": "publication_context",
            "draftId": body.draftId,
            "approvalReceiptId": body.approvalReceiptId,
            "expectedRevision": body.expectedRevision,
        },
    )
    try:
        context = PublicationContext.model_validate(raw)
        expires = host.parse_time(context.expiresAt)
        if context.publicationAuthorized or any(
            raw[key] != value for key, value in expected.items()
        ):
            raise ValueError
    except (ValueError, TypeError, KeyError) as exc:
        raise fail(503, "distribution_context_invalid") from exc
    if saved["draftId"] != body.draftId or data.get("marketplaceListingDigest") not in (
        None,
        context.privateListingDigest,
    ):
        raise fail(409, "distribution_terms_changed")
    scope = distribution_scope(context, binding, listing, result)
    scope_digest = doc_hash(scope)
    with db.transaction():
        studio.fence(db, member, binding, min(expires, until))
        current = studio.load(db, job_id)
        if (
            current["job"]["currentSubmissionId"] != body.submissionId
            or current["signedManifest"]["manifestDigest"] != manifest["manifestDigest"]
            or current.get("validationEnvelope", {}).get("resultDigest")
            != coordinates["resultDigest"]
            or current.get("marketplaceDraftId") != body.draftId
            or current.get("marketplaceListingDigest") not in (None, context.privateListingDigest)
        ):
            raise fail(409, "stale_submission")
        envelope = current.get("distributionConsent")
        matches = envelope is not None and envelope["consent"]["scopeDigest"] == scope_digest
        if isinstance(body, AuthorizeDistribution):
            if body.expectedScopeDigest != scope_digest:
                raise fail(409, "distribution_terms_changed")
            if not matches:
                if envelope and envelope["consent"]["requestId"] == body.requestId:
                    raise fail(409, "distribution_terms_changed")
                envelope = signed(
                    "consent",
                    {
                        "type": "forge.creator.free-distribution-consent.v1",
                        "schemaVersion": 1,
                        "decision": "authorize_free_distribution",
                        "requestId": body.requestId,
                        "decidedAt": timestamp(),
                        "scope": scope,
                        "scopeDigest": scope_digest,
                        "publicationAuthorized": False,
                    },
                )
                current.update(
                    distributionConsent=envelope,
                    marketplaceListingDigest=context.privateListingDigest,
                )
                studio.save(db, current)
            dispatch.enqueue(db, scope, scope_digest)
        elif not matches:
            envelope = None
    return {
        "scope": scope,
        "scopeDigest": scope_digest,
        "consentReceipt": envelope,
    }
