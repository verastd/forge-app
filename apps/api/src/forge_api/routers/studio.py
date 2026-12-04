"""Same-origin Studio BFF endpoints. Every private request needs a signed member assertion."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, Response
from pydantic import Field

from forge_api.services import flags, studio, studio_distribution, studio_marketplace
from forge_api.services.identity import Identity, require_any_identity
from forge_api.services.state import StateDB, get_state_db
from forge_api.services.studio_contract import Digest, Doc, Finalize, ProjectPins, Ref, Wire, fail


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
