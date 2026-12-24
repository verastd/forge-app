"""Durable handoff of creator-authorized releases to the release coordinator."""

import time
from dataclasses import dataclass
from typing import Literal
from uuid import uuid4

from forge_api.services import studio
from forge_api.services.state import StateDB, register_schema
from forge_api.services.studio_contract import Doc, doc_hash, fail

_LEASE_SECONDS = 180
_REVIEW_RECHECK_SECONDS = 120
_RENEW_SECONDS = 45
Outcome = Literal["processed", "renew", "retry", "needs_review", "rejected"]


@dataclass(frozen=True)
class ReleaseScope:
    plugin: str
    publisher: str
    property_ref: str


register_schema(
    "studio_release_dispatch_v1",
    [
        """CREATE TABLE IF NOT EXISTS studio_release_dispatch (
            scope_digest TEXT PRIMARY KEY,
            job TEXT NOT NULL, submission TEXT NOT NULL, draft TEXT NOT NULL,
            approval TEXT NOT NULL,
            plugin TEXT NOT NULL, version TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
            due_at INTEGER NOT NULL, lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0
        )""",
        """CREATE INDEX IF NOT EXISTS studio_release_dispatch_due
            ON studio_release_dispatch(status, due_at, scope_digest)""",
        """CREATE INDEX IF NOT EXISTS studio_release_dispatch_draft
            ON studio_release_dispatch(draft, job, submission)""",
    ],
)


def enqueue(db: StateDB, scope: Doc, scope_digest: str) -> None:
    """Call within the transaction that persists the signed consent."""
    db.execute(
        """INSERT INTO studio_release_dispatch
        (scope_digest, job, submission, draft, approval, plugin, version, due_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(scope_digest) DO NOTHING""",
        (
            scope_digest,
            scope["jobId"],
            scope["submissionId"],
            scope["draftId"],
            scope["approvalReceiptId"],
            scope["pluginId"],
            scope["version"],
            int(time.time()),
        ),
    )
    # If the creator authorizes revised terms for the same draft, retire older outstanding leases.
    db.execute(
        """UPDATE studio_release_dispatch SET status='withdrawn', lease=NULL, lease_until=0
        WHERE job=? AND submission=? AND draft=? AND scope_digest<>?
        AND status IN ('queued','running','needs_review','published')""",
        (scope["jobId"], scope["submissionId"], scope["draftId"], scope_digest),
    )


def withdraw(db: StateDB, job: str, submission: str, draft: str) -> None:
    db.execute(
        """UPDATE studio_release_dispatch SET status='withdrawn', lease=NULL, lease_until=0
        WHERE job=? AND submission=? AND draft=?
        AND status IN ('queued','running','needs_review','published')""",
        (job, submission, draft),
    )


def claim(db: StateDB, scope: ReleaseScope | None = None) -> Doc | None:
    now = int(time.time())
    with db.transaction():
        selection = ""
        params: tuple[int | str, ...] = (now,)
        if scope is not None:
            selection = """AND o.plugin=? AND EXISTS (
                SELECT 1 FROM studio_jobs j WHERE j.id=o.job AND j.member=? AND j.property=?)"""
            params += (scope.plugin, scope.publisher, scope.property_ref)
        row = db.query_one(
            f"""SELECT scope_digest,job,submission,draft,approval,plugin,version,attempts
            FROM studio_release_dispatch o
            WHERE status IN ('queued','running','needs_review','published')
            AND due_at<=? {selection}
            ORDER BY due_at,scope_digest LIMIT 1""",
            params,
        )
        if row is None:
            return None
        lease, expires = str(uuid4()), now + _LEASE_SECONDS
        db.execute(
            """UPDATE studio_release_dispatch SET status='running', attempts=attempts+1,
            lease=?, lease_until=?, due_at=? WHERE scope_digest=?""",
            (lease, expires, expires, row["scope_digest"]),
        )
    return {
        "scopeDigest": row["scope_digest"],
        "jobId": row["job"],
        "submissionId": row["submission"],
        "draftId": row["draft"],
        "approvalReceiptId": row["approval"],
        "pluginId": row["plugin"],
        "version": row["version"],
        "leaseId": lease,
        "leaseExpiresAt": expires,
        "attempt": row["attempts"] + 1,
    }


def finish(
    db: StateDB, scope_digest: str, lease: str, outcome: Outcome, scope: ReleaseScope | None = None
) -> None:
    now = int(time.time())
    with db.transaction():
        row = db.query_one(
            """SELECT o.attempts,o.plugin,j.member,j.property FROM studio_release_dispatch o
            LEFT JOIN studio_jobs j ON j.id=o.job WHERE scope_digest=?
            AND lease=? AND status='running' AND lease_until>?""",
            (scope_digest, lease, now),
        )
        if row is None:
            raise fail(409, "release_lease_expired")
        check_scope(row, scope)
        status = {"retry": "queued", "renew": "published"}.get(outcome, outcome)
        delay = 0
        if outcome == "retry":
            delay = min(900, 5 * (2 ** min(row["attempts"], 8)))
        elif outcome == "needs_review":
            delay = _REVIEW_RECHECK_SECONDS
        elif outcome == "renew":
            delay = _RENEW_SECONDS
        db.execute(
            """UPDATE studio_release_dispatch SET status=?, due_at=?, lease=NULL, lease_until=0,
            attempts=CASE WHEN ?='published' THEN 0 ELSE attempts END
            WHERE scope_digest=?""",
            (status, now + delay, status, scope_digest),
        )


def check_scope(row: Doc, scope: ReleaseScope | None) -> None:
    if scope is not None and (row["plugin"], row["member"], row["property"]) != (
        scope.plugin,
        scope.publisher,
        scope.property_ref,
    ):
        raise fail(409, "release_lease_expired")


def evidence(
    db: StateDB, scope_digest: str, lease: str, worker_scope: ReleaseScope | None = None
) -> Doc:
    """Read the exact sealed submission, even after the creator starts a new draft."""
    with db.transaction():
        row = db.query_one(
            """SELECT o.job,o.submission,o.draft,o.approval,o.plugin,o.version,j.member,j.property
            FROM studio_release_dispatch o JOIN studio_jobs j ON j.id=o.job
            WHERE o.scope_digest=? AND o.lease=? AND o.status='running' AND o.lease_until>?""",
            (scope_digest, lease, int(time.time())),
        )
        if row is None:
            raise fail(409, "release_lease_expired")
        check_scope(row, worker_scope)
        current = studio.load(db, row["job"])
        data = (
            current
            if current["job"]["currentSubmissionId"] == row["submission"]
            else studio.archived_submission(db, row["job"], row["submission"])
        )
        envelope = data.get("distributionConsent", {})
        consent = envelope.get("consent", {})
        scope = consent.get("scope", {})
        expected = {
            "jobId": row["job"],
            "submissionId": row["submission"],
            "draftId": row["draft"],
            "approvalReceiptId": row["approval"],
            "pluginId": row["plugin"],
            "version": row["version"],
            "publisherRef": row["member"],
        }
        if (
            consent.get("scopeDigest") != scope_digest
            or doc_hash(scope) != scope_digest
            or any(scope.get(key) != value for key, value in expected.items())
        ):
            raise fail(409, "release_evidence_changed")
    return {
        "scopeDigest": scope_digest,
        **{
            key: data[key]
            for key in (
                "distributionConsent",
                "signedManifest",
                "signedReceipt",
                "validationEnvelope",
                "source",
            )
        },
    }
