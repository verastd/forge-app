"""Same-origin Studio BFF endpoints. Every private request needs a signed member assertion."""

import json
import os
from secrets import compare_digest
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Header, Response
from pydantic import Field

from forge_api.services import (
    flags,
    studio,
    studio_distribution,
    studio_marketplace,
    studio_release_dispatch,
)
from forge_api.services import studio_host as host
from forge_api.services.identity import Identity, require_any_identity
from forge_api.services.state import StateDB, get_state_db
from forge_api.services.studio_contract import Digest, Doc, Finalize, ProjectPins, Ref, Wire, fail
from forge_api.services.studio_marketplace import PluginId, Uuid


def gate(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    if not flags.is_enabled("creator_studio"):
        raise fail(404, "studio_disabled")


router = APIRouter(prefix="/api/studio", dependencies=[Depends(gate)])
Member = Annotated[Identity, Depends(require_any_identity)]
DB = Annotated[StateDB, Depends(get_state_db)]


class Handoff(Wire):
    code: str = Field(min_length=16, max_length=2048, pattern=r"^[A-Za-z0-9._~-]+$")


class NewJob(Wire):
    brief: str = Field(min_length=1, max_length=4000)
    projectType: Ref = "greeting"
    expectedPins: ProjectPins | None = None


class Edit(Wire):
    path: str = Field(min_length=1, max_length=240)
    text: str | None = Field(max_length=49152)
    expectedDigest: Digest | None
    idempotencyKey: Ref | None = None


class Revision(Wire):
    parentSubmissionId: Ref


class PreviewTarget(Wire):
    submissionId: Ref
    artifactDigest: Digest


class ReleaseCoordinatorScope(Wire):
    plugin: PluginId
    publisher: Ref
    property_ref: Uuid


def require_release_coordinator(
    authorization: Annotated[str | None, Header()] = None,
) -> studio_release_dispatch.ReleaseScope:
    """The coordinator identity is independent of browser sessions and general Studio keys."""
    token = os.environ.get("FORGE_STUDIO_RELEASE_DISPATCH_TOKEN", "")
    if len(token) < 32 or not host.marketplace_distribution_enabled():
        raise fail(404, "release_dispatch_unavailable")
    if not authorization or not compare_digest(
        authorization.encode(), ("Bearer " + token).encode()
    ):
        raise fail(403, "release_dispatch_denied")
    raw_scope = os.environ.get("FORGE_STUDIO_RELEASE_DISPATCH_SCOPE")
    if not raw_scope:
        raise fail(503, "release_dispatch_unavailable")
    try:
        scope = ReleaseCoordinatorScope.model_validate(json.loads(raw_scope))
    except ValueError as exc:
        raise fail(503, "release_dispatch_unavailable") from exc
    return studio_release_dispatch.ReleaseScope(scope.plugin, scope.publisher, scope.property_ref)


Coordinator = Annotated[studio_release_dispatch.ReleaseScope, Depends(require_release_coordinator)]


class ReleaseLease(Wire):
    scopeDigest: Digest
    leaseId: Uuid


class ReleaseCompletion(ReleaseLease):
    outcome: studio_release_dispatch.Outcome


@router.post("/release-dispatch/claim")
def claim_release(db: DB, scope: Coordinator) -> Doc:
    return {"release": studio_release_dispatch.claim(db, scope)}


@router.post("/release-dispatch/evidence")
def read_release_evidence(body: ReleaseLease, db: DB, scope: Coordinator) -> Doc:
    return studio_release_dispatch.evidence(db, body.scopeDigest, body.leaseId, scope)


@router.post("/release-dispatch/finish")
def finish_release(body: ReleaseCompletion, db: DB, scope: Coordinator) -> Doc:
    if body.outcome == "renew" and scope is None:
        raise fail(422, "release_renewal_not_enabled")
    studio_release_dispatch.finish(db, body.scopeDigest, body.leaseId, body.outcome, scope)
    return {"recorded": True}


@router.post("/connect")
def connect(body: Handoff, actor: Member, db: DB) -> Doc:
    studio.connect(db, actor.member_id, body.code)
    return {"connected": True}


@router.get("/jobs")
def jobs(actor: Member, db: DB) -> Doc:
    return studio.overview(db, actor.member_id)


@router.post("/jobs")
def create(body: NewJob, actor: Member, db: DB) -> Doc:
    brief = body.brief.strip()
    if not brief:
        raise fail(422, "brief_required")
    return studio.create(db, actor.member_id, brief, body.projectType, body.expectedPins)


@router.get("/jobs/{job_id}")
def read(job_id: str, actor: Member, db: DB, submissionId: Ref | None = None) -> Doc:
    if submissionId is not None:
        return studio.submission_status(db, actor.member_id, job_id, submissionId)
    return studio.read(db, actor.member_id, job_id)


@router.put("/jobs/{job_id}/file")
def file(job_id: str, body: Edit, actor: Member, db: DB) -> Doc:
    return studio.write_file(
        db, actor.member_id, job_id, body.path, body.text, body.expectedDigest, body.idempotencyKey
    )


@router.post("/jobs/{job_id}/finalize")
def finalize(job_id: str, body: Finalize, actor: Member, db: DB) -> Doc:
    return studio.finalize(db, actor.member_id, job_id, body)


@router.post("/jobs/{job_id}/revise")
def revise(job_id: str, body: Revision, actor: Member, db: DB) -> Doc:
    return studio.revise(db, actor.member_id, job_id, body.parentSubmissionId)


@router.post("/jobs/{job_id}/preview")
def preview(job_id: str, actor: Member, db: DB, body: PreviewTarget | None = None) -> Doc:
    return studio.playable(
        db,
        actor.member_id,
        job_id,
        body.submissionId if body else None,
        body.artifactDigest if body else None,
    )


@router.get("/jobs/{job_id}/release-state")
def release_state(job_id: str, actor: Member, db: DB) -> Doc:
    return studio.release_state(db, actor.member_id, job_id)


@router.post("/jobs/{job_id}/marketplace-draft")
def marketplace_draft(
    job_id: str,
    body: Annotated[
        studio_marketplace.DraftAction | studio_distribution.DistributionAction, Body()
    ],
    actor: Member,
    db: DB,
) -> Doc:
    if isinstance(
        body, (studio_distribution.DistributionStatus, studio_distribution.AuthorizeDistribution)
    ):
        return studio_distribution.distribution(db, actor.member_id, job_id, body)
    return studio_marketplace.review_draft(db, actor.member_id, job_id, body)
