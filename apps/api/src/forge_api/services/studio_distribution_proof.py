"""Read-only Studio consent check for the Marketplace release preflight."""

import base64
import json
from datetime import UTC, datetime
from uuid import UUID

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from forge_api.services.errors import ApiError
from forge_api.services.studio_contract import Doc, canonical, digest, doc_hash


def matches_free_distribution(
    envelope: Doc | None,
    *,
    key_id: str,
    public_key: Ed25519PublicKey,
    context: Doc,
    binding: Doc,
    public_scope: Doc,
    public_listing: bytes,
    release_manifest: bytes,
    now: datetime,
) -> bool:
    """Match a signed receipt to current host authority and independently checked materials."""
    if not envelope:
        return False
    try:
        consent = envelope["consent"]
        body = canonical(consent)
        scope = consent["scope"]
        public_key.verify(
            base64.b64decode(envelope["signature"] + "==", altchars=b"-_", validate=True), body
        )
        decision_time = datetime.fromisoformat(consent["decidedAt"])
        expires = datetime.fromisoformat(context["expiresAt"])
        if not (
            consent["issuer"] == "forge-app"
            and consent["keyId"] == key_id
            and consent["type"] == "forge.creator.free-distribution-consent.v1"
            and type(consent["schemaVersion"]) is int
            and consent["schemaVersion"] == 1
            and consent["decision"] == "authorize_free_distribution"
            and consent["publicationAuthorized"] is False
            and context["publicationAuthorized"] is False
            and type(context["schemaVersion"]) is int
            and context["schemaVersion"] == 1
            and str(UUID(consent["requestId"])) == consent["requestId"]
            and decision_time <= now.astimezone(UTC) < expires
            and envelope["consentDigest"] == digest(body)
            and consent["scopeDigest"] == doc_hash(scope)
        ):
            return False
        current = {
            k: context[k]
            for k in (
                "draftId",
                "approvalReceiptId",
                "revision",
                "projectId",
                "jobId",
                "submissionId",
                "publisherRef",
                "pluginId",
                "version",
                "artifactDigest",
                "resultDigest",
                "studioManifestDigest",
                "privateListingDigest",
                "sentinelPolicyVersion",
            )
        }
        listing = scope["publicListing"]
        manifest = json.loads(release_manifest)
        behavior = {"behavior": listing["summary"], "capabilities": []}
        if "sentinelReview" in context:
            staged = context["sentinelReview"]
            if (
                not staged
                or staged.get("scope") != public_scope
                or staged.get("scopeDigest") != doc_hash(public_scope)
            ):
                return False
        expected = {
            **current,
            **{k: binding[k] for k in ("subjectRef", "propertyRef", "expectedEpoch")},
            "audience": "public",
            "publicListing": listing,
            "declaredBehavior": behavior,
            "publicListingDigest": digest(public_listing),
            "releaseManifestDigest": digest(release_manifest),
            "publicMediaDigests": [],
            "behaviorDigest": doc_hash(behavior),
        }
        return (
            canonical(manifest) == release_manifest
            and manifest["id"] == context["pluginId"]
            and manifest["version"] == context["version"]
            and manifest["capabilities"] == []
            and context["price"] == listing["price"] == "free"
            and listing["audience"] == expected["audience"]
            and listing["version"] == context["version"]
            and listing["additionalCost"] == listing["dataAccess"] == "none"
            and canonical(listing) == public_listing
            and canonical(expected) == canonical(scope)
            and all(
                public_scope[k] == expected[k]
                for k in (
                    "approvalReceiptId",
                    "artifactDigest",
                    "privateListingDigest",
                    "releaseManifestDigest",
                    "publicListingDigest",
                    "publicMediaDigests",
                    "behaviorDigest",
                    "sentinelPolicyVersion",
                )
            )
        )
    except (InvalidSignature, KeyError, ValueError, TypeError, AttributeError, ApiError):
        return False
