"""Server-side lease authority for a governed GitHub issue."""

import os
from datetime import datetime
from ipaddress import ip_address
from typing import Literal
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, Field, field_validator

from forge_api.services.brief import UPSTREAM_REPO, is_valid_login
from forge_api.services.errors import ApiError
from forge_api.services.identity import Identity
from forge_api.services.rail_adapters.base import OutboundCall, TransportFailure, bounded_send


class AuthorityLease(BaseModel):
    id: int = Field(strict=True, gt=0)
    holderId: str = Field(pattern=r"^[1-9][0-9]{0,19}$")
    holderLogin: str
    claimedAt: datetime
    expiresAt: datetime
    linkedPr: int | None = Field(strict=True, gt=0)

    @field_validator("holderLogin")
    @classmethod
    def github_login(cls, value: str) -> str:
        if not is_valid_login(value):
            raise ValueError("invalid login")
        return value

    @field_validator("claimedAt", "expiresAt")
    @classmethod
    def aware_time(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("missing timezone")
        return value


class Reply(BaseModel):
    lease: AuthorityLease | None


def unavailable() -> ApiError:
    return ApiError(503, {"error": "authority_unavailable"}, headers={"Retry-After": "10"})


def endpoint() -> tuple[str, str]:
    url = os.getenv("FORGE_FOREMAN_URL", "").rstrip("/")
    token = os.getenv("FOREMAN_BRIDGE_TOKEN", "")
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        loopback = host == "localhost"
        if not loopback:
            try:
                loopback = ip_address(host).is_loopback
            except ValueError:
                pass
        if (
            not host or parsed.username is not None or parsed.password is not None
            or parsed.path or parsed.query or parsed.fragment
            or not (parsed.scheme == "https" or (parsed.scheme == "http" and loopback))
            or len(token) < 32
        ):
            raise unavailable()
    except ValueError:
        raise unavailable() from None
    return url + "/internal/bridge/v1/claims", token


def denial(reason: object) -> str:
    if not isinstance(reason, str):
        return "claim_denied"
    if reason in (
        "beta-invitation-required", "direct-assignment-incomplete", "direct-assignment-other",
        "acceptance-tests-missing", "acceptance-check-unavailable",
    ):
        return reason.replace("-", "_")
    for tier in ("T1", "T2", "T3"):
        if reason.startswith(f"tier-floor:{tier} "):
            return f"tier_floor_{tier.lower()}"
    for prefix, code in (
        ("cooldown-active ", "foreman_cooldown"),
        ("tier-review-pending ", "tier_review_pending"),
        ("concurrent-claim-cap ", "claim_limit"),
        ("size:", "size_tier_required"),
    ):
        if reason.startswith(prefix):
            return code
    return "claim_denied"


def request(
    client: httpx.Client,
    action: Literal["status", "claim", "release"],
    issue: int,
    member: Identity | None = None,
    expected: int | None = None,
    operation_id: str | None = None,
) -> AuthorityLease | None:
    if member is not None and not member.github:
        raise ApiError(403, {"error": "github_required"})
    url, token = endpoint()
    body: dict[str, str | int] = {"action": action, "repository": UPSTREAM_REPO, "issue": issue}
    if member is not None:
        body["githubUserId"] = member.sub
    if expected is not None:
        body["expectedLeaseId"] = expected
    if operation_id is not None:
        body["operationId"] = operation_id
    try:
        response = bounded_send(client, OutboundCall(
            "POST", url, {"Authorization": f"Bearer {token}", "Accept-Encoding": "identity"},
            body=body, secret_headers=frozenset({"Authorization"}),
        ), total_timeout=7.0, limit=8192)
        data = response.json()
        if response.status == 200:
            answer = Reply.model_validate(data).lease
            if answer is not None and answer.expiresAt < answer.claimedAt:
                raise unavailable()
            if action == "claim" and (not answer or not member or answer.holderId != member.sub):
                raise unavailable()
            if action == "release" and answer is not None:
                raise unavailable()
            return answer
        if isinstance(data, dict) and (response.status, data.get("error")) in (
            (403, "claim_denied"), (409, "claim_conflict"), (404, "not_found"),
        ):
            if data.get("reason") == "legacy_holder_requires_reconciliation":
                raise ApiError(409, {"error": "claim_reconciliation_required"})
            code = data["error"]
            if code == "claim_denied":
                code = denial(data.get("reason"))
            raise ApiError(response.status, {"error": code})
    except (ValueError, TransportFailure):
        raise unavailable() from None
    raise unavailable()
