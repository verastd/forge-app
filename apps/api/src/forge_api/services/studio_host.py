"""Authenticated server-to-server calls to the Meadowbrook parcel host."""

import os
import re
import time
from datetime import datetime
from urllib.parse import urlsplit

import httpx

from forge_api.services.errors import ApiError
from forge_api.services.studio_contract import STUDIO_PRODUCT_ID, Doc, fail

LOT = "7247028"
STAGING_BROWSER_ORIGIN = "https://multyverz-meadowbrook-staging.vercel.app"
STAGING_CALLBACK_ORIGIN = "https://multyverz-meadowbrook-callbacks-staging.vercel.app"
PRODUCT_CALLBACK = "/api/forge/studio/product"
PRODUCT_PREVIEW = re.compile(
    r"https://multyverz-meadowbrook-callbacks-[a-z0-9]{9}-vera-3343\.vercel\.app"
)
STUDIO_CALLBACK_PATHS = frozenset(
    {
        "/api/forge/studio/redeem",
        "/api/forge/studio/recheck",
        "/api/forge/studio/preview",
        "/api/forge/studio/release-state",
        "/api/forge/studio/marketplace-draft",
        PRODUCT_CALLBACK,
    }
)


def origin(name: str) -> str:
    value = os.environ.get(name, "").rstrip("/")
    parts = urlsplit(value)
    if (
        not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or parts.path
        or (
            parts.scheme != "https"
            and not (parts.scheme == "http" and parts.hostname in {"localhost", "127.0.0.1", "::1"})
        )
    ):
        raise fail(503, "integration_unavailable")
    return value


def callback_refusal(response: httpx.Response, path: str) -> ApiError:
    # An edge protection page or a service credential failure says nothing about the owner.
    media = response.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media == "application/json" and len(response.content) <= 8192:
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict):
            code = body.get("error")
            if path == PRODUCT_CALLBACK and response.status_code == 409:
                if code == "studio_product_binding_conflict":
                    return fail(409, "studio_product_binding_conflict")
            if path == "/api/forge/studio/marketplace-draft":
                if response.status_code == 404 and code == "review_unavailable":
                    return fail(404, "marketplace_review_unavailable")
                if response.status_code == 404 and code == "draft_not_found":
                    return fail(404, "marketplace_draft_missing")
                if response.status_code == 400 and code == "invalid_request":
                    return fail(400, "marketplace_listing_invalid")
                if response.status_code == 409:
                    if code in (
                        "review_changed",
                        "invalid_transition",
                        "private_approval_required",
                    ):
                        return fail(409, "marketplace_review_changed")
                    if code in ("idempotency_conflict", "draft_exists"):
                        return fail(409, "marketplace_draft_conflict")
                    if code == "play_required":
                        return fail(409, "play_required")
                    if code in ("candidate_mismatch", "candidate_unavailable"):
                        return fail(409, "marketplace_candidate_unavailable")
            if response.status_code == 401 and code == "sign_in_required":
                return fail(401, "host_sign_in_required")
            if response.status_code == 403:
                if code in ("attestation_required", "not_invited", "banned"):
                    return fail(403, code)
                if body.get("decision") == "deny":
                    if body.get("reason") == "no_current_authority":
                        return fail(403, "entitlement_revoked")
                    if code == "no_current_authority":
                        if path == "/api/forge/studio/redeem":
                            return fail(410, "handoff_unusable")
                        return fail(403, "authority_denied")
            if response.status_code == 410 and path == "/api/forge/studio/redeem":
                if code in ("handoff_used", "handoff_expired"):
                    return fail(410, code)
            if response.status_code == 409 and path == "/api/forge/studio/release-state":
                if code == "digest_changed":
                    return fail(409, "stale_submission")
                if code == "release_blocked":
                    return fail(409, "release_blocked")
    return fail(503, "integration_unavailable")


def post_json(url: str, key_env: str, body: Doc, *, edge_token: str | None = None) -> Doc:
    key = os.environ.get(key_env, "")
    if len(key) < 32:
        raise fail(503, "integration_unavailable")
    headers = {"Authorization": "Bearer " + key}
    if edge_token is not None:
        headers["x-vercel-protection-bypass"] = edge_token
    try:
        response = httpx.post(
            url,
            json=body,
            headers=headers,
            follow_redirects=False,
            timeout=12,
            trust_env=False,
        )
        path = urlsplit(url).path
        if path == "/api/forge/studio/marketplace-draft" and response.status_code in {400, 404}:
            raise callback_refusal(response, path)
        if response.status_code in {401, 403, 409, 410} and path in STUDIO_CALLBACK_PATHS:
            raise callback_refusal(response, path)
        if response.status_code in {403, 410}:
            raise fail(403, "authority_denied")
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict):
            raise ValueError
        return data
    except (ValueError, httpx.HTTPError) as exc:
        raise fail(503, "integration_unavailable") from exc


def call(path: str, body: Doc) -> Doc:
    if path not in STUDIO_CALLBACK_PATHS:
        raise fail(503, "integration_unavailable")
    browser = origin("FORGE_STUDIO_HOST_ORIGIN")
    callback_configured = (
        "FORGE_STUDIO_CALLBACK_ORIGIN" in os.environ
        or "FORGE_STUDIO_CALLBACK_EDGE_TOKEN" in os.environ
    )
    if browser == STAGING_BROWSER_ORIGIN or callback_configured:
        callback = origin("FORGE_STUDIO_CALLBACK_ORIGIN")
        edge = os.environ.get("FORGE_STUDIO_CALLBACK_EDGE_TOKEN", "")
        if (
            browser != STAGING_BROWSER_ORIGIN
            or callback != STAGING_CALLBACK_ORIGIN
            or not edge.strip()
        ):
            raise fail(503, "integration_unavailable")
        if path == PRODUCT_CALLBACK and "FORGE_STUDIO_PRODUCT_CALLBACK_ORIGIN" in os.environ:
            callback = origin("FORGE_STUDIO_PRODUCT_CALLBACK_ORIGIN")
            if callback != STAGING_CALLBACK_ORIGIN and not PRODUCT_PREVIEW.fullmatch(callback):
                raise fail(503, "integration_unavailable")
        return post_json(callback + path, "FORGE_STUDIO_HOST_TOKEN", body, edge_token=edge)
    return post_json(browser + path, "FORGE_STUDIO_HOST_TOKEN", body)


def product_reservations_enabled() -> bool:
    return os.environ.get("FORGE_STUDIO_MARKETPLACE_PRODUCT_IDS") == "1"


def reserve_product(binding: Doc, project_id: str, member: str) -> str:
    answer = call(
        PRODUCT_CALLBACK,
        {
            "projectId": project_id,
            "publisherRef": member,
            "subjectRef": binding["subjectRef"],
            "propertyRef": binding["propertyRef"],
            "expectedEpoch": binding["ownerEpoch"],
        },
    )
    plugin_id = answer.get("pluginId")
    if (
        type(answer.get("schemaVersion")) is not int
        or answer["schemaVersion"] != 1
        or answer.get("projectId") != project_id
        or answer.get("publisherRef") != member
        or not isinstance(plugin_id, str)
        or not re.fullmatch(STUDIO_PRODUCT_ID, plugin_id)
    ):
        raise fail(503, "invalid_studio_product")
    return plugin_id


def parse_time(value: object) -> float:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError
    return datetime.fromisoformat(value).timestamp()


def decision(data: Doc, operation: str, expected: Doc | None = None) -> float:
    if data.get("decision") == "deny":
        raise fail(403, "entitlement_revoked")
    try:
        now = time.time()
        until = parse_time(data["expiresAt"])
        observed = parse_time(data["observedAt"])
        if (
            data["version"] != 1
            or data["decision"] != "allow"
            or data["relationship"] != "owner"
            or data["operation"] != operation
            or not now < until <= observed + 300
            or not now - 300 <= observed <= now + 5
        ):
            raise ValueError
        for field in ("ownerEpoch", "propertyRef", "subjectRef", "evidenceRef"):
            value = data[field]
            if not isinstance(value, str) or not 0 < len(value) <= 128:
                raise ValueError
        if expected and any(
            data[key] != expected[key] for key in ("ownerEpoch", "propertyRef", "subjectRef")
        ):
            raise fail(403, "entitlement_revoked")
        return until
    except (ValueError, KeyError, TypeError) as exc:
        raise fail(503, "entitlement_unavailable") from exc


def redeem(code: str) -> Doc:
    data = call("/api/forge/studio/redeem", {"code": code})
    if not isinstance(data.get("blklot"), str) or not re.fullmatch(
        r"[A-Z0-9_-]{3,20}", data["blklot"]
    ):
        raise fail(403, "property_outside_pilot")
    decision(data, "context")
    return data


def recheck(binding: Doc, operation: str) -> float:
    data = call(
        "/api/forge/studio/recheck",
        {
            "subjectRef": binding["subjectRef"],
            "propertyRef": binding["propertyRef"],
            "expectedEpoch": binding["ownerEpoch"],
            "operation": operation,
        },
    )
    if "blklot" in data and "blklot" in binding and data["blklot"] != binding["blklot"]:
        raise fail(403, "entitlement_revoked")
    return decision(data, operation, binding)


def preview(binding: Doc, data: Doc) -> str:
    job = data["job"]
    artifact = data["validation"]["artifactDigest"]
    expected = {
        "propertyRef": binding["propertyRef"],
        "ownerEpoch": binding["ownerEpoch"],
        "subjectRef": binding["subjectRef"],
        "jobId": job["jobId"],
        "submissionId": job["currentSubmissionId"],
        "artifactDigest": artifact,
    }
    answer = call(
        "/api/forge/studio/preview", {**expected, "validation": data["validationEnvelope"]}
    )
    if answer.get("state") != "playable" or any(answer.get(k) != v for k, v in expected.items()):
        raise fail(503, "preview_unavailable")
    url = answer.get("previewUrl")
    base = origin("FORGE_STUDIO_HOST_ORIGIN")
    if not isinstance(url, str) or not re.fullmatch(
        re.escape(base) + r"/\?forgePreview=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", url
    ):
        raise fail(503, "preview_unavailable")
    try:
        if parse_time(answer.get("expiresAt")) <= time.time():
            raise ValueError
    except ValueError as exc:
        raise fail(503, "preview_unavailable") from exc
    return url


def marketplace_drafts_enabled() -> bool:
    return os.environ.get("FORGE_STUDIO_MARKETPLACE_DRAFTS") == "1"


def marketplace_reviews_enabled() -> bool:
    return (
        marketplace_drafts_enabled() and os.environ.get("FORGE_STUDIO_MARKETPLACE_REVIEWS") == "1"
    )


def marketplace_distribution_enabled() -> bool:
    return marketplace_reviews_enabled() and os.environ.get("FORGE_STUDIO_FREE_DISTRIBUTION") == "1"


def release_state(binding: Doc, data: Doc) -> Doc:
    job = data["job"]
    expected = {
        "propertyRef": binding["propertyRef"],
        "ownerEpoch": binding["ownerEpoch"],
        "jobId": job["jobId"],
        "submissionId": job["currentSubmissionId"],
    }
    artifact = data["validation"]["artifactDigest"]
    answer = call(
        "/api/forge/studio/release-state",
        {
            "subjectRef": binding["subjectRef"],
            "propertyRef": binding["propertyRef"],
            "expectedEpoch": binding["ownerEpoch"],
            "jobId": job["jobId"],
            "submissionId": job["currentSubmissionId"],
            "artifactDigest": artifact,
        },
    )
    state, revision, receipt = answer.get("state"), answer.get("revision"), answer.get("receiptId")
    parcel = origin("FORGE_STUDIO_HOST_ORIGIN") + "/?forgeParcel=" + binding.get("blklot", LOT)
    if (
        state not in ("unplayed", "played", "approved", "active", "superseded")
        or any(answer.get(k) != v for k, v in expected.items())
        or "artifactDigest" not in answer
        or "receiptId" not in answer
        or (
            answer["artifactDigest"] != artifact
            and not (state == "unplayed" and answer["artifactDigest"] is None)
        )
        or type(revision) is not int
        or not 0 <= revision <= 2**53 - 1
        or (
            receipt is not None
            and (
                not isinstance(receipt, str) or not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", receipt)
            )
        )
        or (state in ("active", "superseded") and not receipt)
        or answer.get("parcelUrl") != parcel
    ):
        raise fail(503, "release_status_unavailable")
    release = {
        k: answer[k]
        for k in ("state", "revision", "receiptId", "artifactDigest", "submissionId", "parcelUrl")
    }
    if (
        marketplace_drafts_enabled()
        and state != "unplayed"
        and answer.get("marketplaceDraftAvailable") is True
    ):
        release["marketplaceDraftAvailable"] = True
    return release
