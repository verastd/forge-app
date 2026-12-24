"""The job-specific part of the existing connector, served by the Studio database owner."""

import hashlib
import hmac
import os
import re
from typing import Annotated

from fastapi import Depends, FastAPI, Header, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from forge_api.http_errors import install_error_handlers
from forge_api.models import AuthorizeCheck, AuthorizeDecision, AuthorizeParams, ConnectedAgentList
from forge_api.routers import mcp
from forge_api.routers import oauth as routes
from forge_api.services import flags, mcp_server, oauth, studio
from forge_api.services.identity import Identity, InvalidAssertion, verify_assertion
from forge_api.services.studio_contract import fail

JOB = re.compile("[a-f0-9]{32}")
Config = Annotated[oauth.ConnectorConfig, Depends(oauth.require_connector)]


def settings(job: str, *, manage: bool = False) -> oauth.ConnectorConfig:
    if not (
        JOB.fullmatch(job)
        and flags.is_enabled("github_signin")
        and flags.is_enabled("creator_studio")
        and (manage or os.getenv("FORGE_STUDIO_CONNECTOR_SUBMIT") == "1")
    ):
        raise fail(404, "creator_connector_disabled")
    origin = oauth.public_origin(os.getenv("FORGE_STUDIO_CREATOR_ORIGIN", ""))
    web = oauth.public_origin(os.getenv("FORGE_STUDIO_WEB_ORIGIN", ""))
    secret = os.getenv("FORGE_STUDIO_CREATOR_OAUTH_SECRET", "")
    if not origin or not web or len(secret) < 32:
        raise fail(503, "creator_connector_unavailable")
    # Registration on one job cannot be presented at another job's issuer.
    key = hmac.new(secret.encode(), ("creator/v1/" + job).encode(), hashlib.sha256).hexdigest()
    return oauth.ConnectorConfig(origin, key, oauth.HOSTED_CLIENT_ORIGINS | {origin, web}, job, web)


def job_config(request: Request) -> oauth.ConnectorConfig:
    path = request.scope["route"].path
    manage = path in ("/consent/grants", "/consent/disconnect/{grant_id}", "/oauth/revoke")
    return settings(request.path_params["creator_job"], manage=manage)


async def consent_identity(
    request: Request, authorization: Annotated[str | None, Header()] = None
) -> Identity:
    # The connector web proxy never receives a reusable Studio browser assertion.
    # The Studio web signs the exact decision path and body with the signed-in member.
    master = os.getenv("FORGE_API_ASSERTION_SECRET", "")
    bearer = mcp_server.bearer_token(authorization or "")
    if len(master) < 32 or not bearer:
        raise fail(401, "unauthenticated")
    try:
        raw = await oauth.read_body(request, oauth.MAX_FORM_BYTES)
    except oauth.BodyTooLarge:
        raise fail(413, "request_too_large") from None
    request.state.consent_body = raw
    path = request.url.path
    derived = hmac.new(
        master.encode(), b"studio-consent-v1\n" + path.encode() + b"\n" + raw, hashlib.sha256
    ).hexdigest()
    try:
        return verify_assertion(bearer, secret=derived)
    except InvalidAssertion:
        raise fail(401, "unauthenticated") from None


Member = Annotated[Identity, Depends(consent_identity)]


def consent_params(request: Request, member: Member) -> AuthorizeParams:
    try:
        return AuthorizeParams.model_validate_json(request.state.consent_body)
    except ValidationError:
        raise fail(400, "invalid_request") from None


Params = Annotated[AuthorizeParams, Depends(consent_params)]


def confirm_owner(db: routes.Db, member: Identity, config: oauth.ConnectorConfig) -> None:
    assert config.job_id
    studio.change(db, member.member_id, config.job_id, "context", lambda _: {})


def check(
    params: Params, config: Config, db: routes.Db, member: Member, response: Response
) -> AuthorizeCheck:
    response.headers.update(oauth.NO_STORE)
    answer = oauth.check_authorization(config, params)
    confirm_owner(db, member, config)
    return answer


def approve(
    params: Params,
    config: Config,
    db: routes.Db,
    member: Member,
    clock: routes.ClockNow,
    response: Response,
) -> AuthorizeDecision:
    response.headers.update(oauth.NO_STORE)
    confirm_owner(db, member, config)
    return oauth.approve_authorization(config, db, params, member, now=int(clock()))


def deny(params: Params, config: Config, member: Member, response: Response) -> AuthorizeDecision:
    response.headers.update(oauth.NO_STORE)
    return oauth.deny_authorization(config, params)


def grants(
    config: Config, db: routes.Db, member: Member, clock: routes.ClockNow, response: Response
) -> ConnectedAgentList:
    response.headers.update(oauth.NO_STORE)
    return oauth.list_grants(db, member.sub, now=int(clock()), resource=config.resource)


def disconnect(
    grant_id: str,
    config: Config,
    db: routes.Db,
    member: Member,
    clock: routes.ClockNow,
    response: Response,
) -> ConnectedAgentList:
    response.headers.update(oauth.NO_STORE)
    return oauth.revoke_user_grant(
        db, member.sub, grant_id, now=int(clock()), resource=config.resource
    )


def install(app: FastAPI) -> None:
    lane = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    install_error_handlers(lane)
    lane.add_middleware(
        CORSMiddleware,
        allow_origins=sorted(oauth.HOSTED_CLIENT_ORIGINS),
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Mcp-Protocol-Version", "Mcp-Session-Id"],
        expose_headers=["WWW-Authenticate"],
    )
    lane.dependency_overrides[oauth.require_connector] = job_config
    lane.dependency_overrides[mcp_server.get_mcp_registry] = lambda: mcp_server.McpRegistry()
    # Expose only the public OAuth operations and the scoped Studio consent broker.
    lane.include_router(mcp.router)
    lane.post("/oauth/register", status_code=201)(routes.register)
    lane.post("/oauth/token")(routes.token)
    lane.post("/oauth/revoke")(routes.revoke)
    lane.post("/consent/check")(check)
    lane.post("/consent/approve")(approve)
    lane.post("/consent/deny")(deny)
    lane.post("/consent/grants")(grants)
    lane.post("/consent/disconnect/{grant_id}")(disconnect)
    app.mount("/creator/{creator_job}", lane)

    @app.get("/.well-known/oauth-protected-resource/creator/{creator_job}/mcp")
    def resource(creator_job: str) -> dict[str, object]:
        return oauth.protected_resource_metadata(settings(creator_job))

    @app.get("/.well-known/oauth-authorization-server/creator/{creator_job}")
    def issuer(creator_job: str) -> dict[str, object]:
        return oauth.authorization_server_metadata(settings(creator_job))
