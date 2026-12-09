from concurrent.futures import ThreadPoolExecutor

import pytest

from forge_api.services import studio_release_dispatch as dispatch
from forge_api.services.errors import ApiError
from forge_api.services.state import StateDB
from forge_api.services.studio_contract import doc_hash


def test_dispatch_concurrency_retry_and_withdrawal(tmp_path, monkeypatch):
    first = StateDB(tmp_path / "dispatch.db")
    second = StateDB(first.path)
    first.apply_schemas()
    second.apply_schemas()
    clock = [1200]
    monkeypatch.setattr(dispatch.time, "time", lambda: clock[0])
    scope = {
        "jobId": "job-a",
        "submissionId": "submission-a",
        "draftId": "draft-a",
        "approvalReceiptId": "approval-a",
        "pluginId": "park-welcome",
        "version": "0.1.1",
    }
    other = {
        **scope,
        "jobId": "job-b",
        "submissionId": "submission-b",
        "draftId": "draft-b",
        "approvalReceiptId": "approval-b",
        "pluginId": "museum-guide",
    }
    try:
        for candidate in (scope, other, scope):
            with first.transaction():
                dispatch.enqueue(first, candidate, doc_hash(candidate))
        with ThreadPoolExecutor(max_workers=2) as runs:
            claimed = list(runs.map(dispatch.claim, (first, second)))
        assert all(claimed)
        assert {item["pluginId"] for item in claimed} == {"park-welcome", "museum-guide"}
        a, b = sorted(claimed, key=lambda item: item["jobId"])
        assert dispatch.claim(first) is None

        dispatch.finish(first, a["scopeDigest"], a["leaseId"], "retry")
        assert dispatch.claim(second) is None
        clock[0] += 10
        retried = dispatch.claim(second)
        assert retried["scopeDigest"] == a["scopeDigest"] and retried["attempt"] == 2
        with pytest.raises(ApiError, match="release_lease_expired"):
            dispatch.finish(first, a["scopeDigest"], a["leaseId"], "processed")
        dispatch.withdraw(first, scope["jobId"], scope["submissionId"], scope["draftId"])
        with pytest.raises(ApiError, match="release_lease_expired"):
            dispatch.finish(second, retried["scopeDigest"], retried["leaseId"], "processed")

        clock[0] = b["leaseExpiresAt"]
        recovered = dispatch.claim(first)
        assert recovered["scopeDigest"] == b["scopeDigest"] and recovered["attempt"] == 2
        dispatch.finish(first, recovered["scopeDigest"], recovered["leaseId"], "processed")
        assert dispatch.claim(second) is None
    finally:
        first.close()
        second.close()


def test_scoped_worker_cannot_claim_or_ack_another_property(tmp_path, monkeypatch):
    db = StateDB(tmp_path / "scoped.db")
    db.apply_schemas()
    clock = [1200]
    monkeypatch.setattr(dispatch.time, "time", lambda: clock[0])
    target = dispatch.ReleaseScope("signal-run", "gh:123", "property-a")
    other = dispatch.ReleaseScope("signal-run", "gh:123", "property-b")
    try:
        for prop in (target.property_ref, other.property_ref):
            db.execute(
                """INSERT INTO studio_jobs(id,member,property,epoch,content)
                VALUES (?,?,?,'test',X'AB')""",
                (prop, target.publisher, prop),
            )
            scope = {
                "jobId": prop,
                "submissionId": prop,
                "draftId": prop,
                "approvalReceiptId": prop,
                "pluginId": target.plugin,
                "version": "0.1.1",
            }
            with db.transaction():
                dispatch.enqueue(db, scope, doc_hash(scope))
        first = dispatch.claim(db, target)
        assert first["jobId"] == target.property_ref
        assert dispatch.claim(db, target) is None
        with pytest.raises(ApiError, match="release_lease_expired"):
            dispatch.finish(db, first["scopeDigest"], first["leaseId"], "renew", other)
        dispatch.finish(db, first["scopeDigest"], first["leaseId"], "renew", target)
        assert dispatch.claim(db, target) is None
        clock[0] += 45
        renewed = dispatch.claim(db, target)
        assert renewed["scopeDigest"] == first["scopeDigest"] and renewed["attempt"] == 1
        still_queued = dispatch.claim(db, other)
        assert still_queued["jobId"] == other.property_ref
    finally:
        db.close()
