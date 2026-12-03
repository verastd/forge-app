"""Private, owner-bound projects and atomic submission intake for Meadowbrook."""

import hashlib
import json
import time
from collections.abc import Callable

from forge_api.services import studio_host as host
from forge_api.services.state import StateDB, register_schema
from forge_api.services.studio_contract import (
    Doc,
    Finalize,
    check_edit,
    digest,
    doc_hash,
    fail,
    inventory,
    new_id,
    pack,
    seal,
    start_job,
    starter_for,
    unpack,
)

register_schema(
    "creator_studio_v1",
    [
        """CREATE TABLE IF NOT EXISTS studio_links (
        member TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, property TEXT NOT NULL,
        epoch TEXT NOT NULL, binding TEXT NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS studio_jobs (
        id TEXT PRIMARY KEY, member TEXT NOT NULL, property TEXT NOT NULL, epoch TEXT NOT NULL,
        content BLOB NOT NULL, UNIQUE(member,property,epoch))""",
        """CREATE TABLE IF NOT EXISTS studio_handoffs (
            digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)""",
        """CREATE TABLE IF NOT EXISTS studio_outbox (
        submission TEXT PRIMARY KEY, job TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0,
            next_try INTEGER NOT NULL DEFAULT 0)""",
        """CREATE TABLE IF NOT EXISTS studio_edits (
            member TEXT, request_key TEXT, digest TEXT NOT NULL, result TEXT NOT NULL,
            PRIMARY KEY(member,request_key))""",
        """CREATE TABLE IF NOT EXISTS studio_attempts (
            job TEXT, submission TEXT, content BLOB NOT NULL, PRIMARY KEY(job,submission))""",
        """CREATE TABLE IF NOT EXISTS studio_requests (
        member TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT NOT NULL, job TEXT NOT NULL,
        PRIMARY KEY(member,request_key))""",
    ],
)


def connect(db: StateDB, member: str, code: str) -> None:
    hashed = hashlib.sha256(code.encode()).hexdigest()
    if db.query_one("SELECT 1 FROM studio_handoffs WHERE digest=?", (hashed,)):
        raise fail(409, "handoff_used")
    answer = host.redeem(code)
    binding = {k: answer[k] for k in ("subjectRef", "propertyRef", "ownerEpoch")}
    with db.transaction():
        if db.query_one("SELECT 1 FROM studio_handoffs WHERE digest=?", (hashed,)):
            raise fail(409, "handoff_used")
        db.execute("DELETE FROM studio_handoffs WHERE expires<?", (int(time.time()),))
        db.execute("INSERT INTO studio_handoffs VALUES (?,?)", (hashed, int(time.time()) + 86400))
        conflict = db.query_one(
            "SELECT 1 FROM studio_links WHERE (member=? AND subject<>?) "
            "OR (subject=? AND member<>?)",
            (member, binding["subjectRef"], binding["subjectRef"], member),
        )
        if conflict:
            raise fail(403, "already_linked")
        db.execute(
            """INSERT INTO studio_links VALUES (?,?,?,?,?) ON CONFLICT(member) DO UPDATE
                    SET property=excluded.property, epoch=excluded.epoch,
                        binding=excluded.binding""",
            (
                member,
                binding["subjectRef"],
                binding["propertyRef"],
                binding["ownerEpoch"],
                json.dumps(binding),
            ),
        )


def binding_for(db: StateDB, member: str) -> Doc:
    row = db.query_one("SELECT binding FROM studio_links WHERE member=?", (member,))
    if not row:
        raise fail(404, "not_found")
    binding: Doc = json.loads(row["binding"])
    return binding


def fence(db: StateDB, member: str, binding: Doc, until: float) -> None:
    if time.time() >= until or binding_for(db, member) != binding:
        raise fail(403, "entitlement_expired")


def overview(db: StateDB, member: str) -> Doc:
    binding = binding_for(db, member)
    until = host.recheck(binding, "context")
    with db.transaction():
        fence(db, member, binding, until)
        rows = db.query_all(
            "SELECT id FROM studio_jobs WHERE member=? AND property=? AND epoch=?",
            (member, binding["propertyRef"], binding["ownerEpoch"]),
        )
    return {"propertyName": "84 Meadowbrook Dr", "jobIds": [r["id"] for r in rows]}


def create(db: StateDB, member: str, brief: str) -> Doc:
    binding = binding_for(db, member)
    until = host.recheck(binding, "draft")
    args = (member, binding["propertyRef"], binding["ownerEpoch"])
    with db.transaction():
        fence(db, member, binding, until)
        row = db.query_one(
            "SELECT id FROM studio_jobs WHERE member=? AND property=? AND epoch=?", args
        )
        if row:
            return {"jobId": row["id"]}
        tenant = "owner-" + hashlib.sha256(binding["subjectRef"].encode()).hexdigest()
        data = start_job(
            starter_for(binding["propertyRef"]), member, tenant, binding["ownerEpoch"], brief
        )
        job_id = data["job"]["jobId"]
        db.execute(
            "INSERT INTO studio_jobs VALUES (?,?,?,?,?)", (job_id, *args, pack(job_id, data))
        )
        return {"jobId": job_id}


def authorized(db: StateDB, member: str, job_id: str, operation: str) -> tuple[Doc, float]:
    row = db.query_one(
        "SELECT property,epoch FROM studio_jobs WHERE member=? AND id=?", (member, job_id)
    )
    if not row:
        raise fail(404, "not_found")
    binding = binding_for(db, member)
    if (row["property"], row["epoch"]) != (binding["propertyRef"], binding["ownerEpoch"]):
        raise fail(403, "entitlement_revoked")
    return binding, host.recheck(binding, operation)


def load(db: StateDB, job_id: str) -> Doc:
    row = db.query_one("SELECT content FROM studio_jobs WHERE id=?", (job_id,))
    if not row:
        raise fail(404, "not_found")
    return unpack(job_id, row["content"])


def save(db: StateDB, data: Doc) -> None:
    job = data["job"]
    job["stateRevision"] += 1
    db.execute(
        "UPDATE studio_jobs SET content=? WHERE id=?", (pack(job["jobId"], data), job["jobId"])
    )


def read(db: StateDB, member: str, job_id: str) -> Doc:
    binding, until = authorized(db, member, job_id, "context")
    with db.transaction():
        fence(db, member, binding, until)
        data = load(db, job_id)
    inv = inventory(data["source"])
    return {
        **{
            k: data[k]
            for k in (
                "job",
                "signedManifest",
                "source",
                "draftRevision",
                "parentSubmissionId",
                "signedReceipt",
                "validation",
            )
            if k in data
        },
        "inventory": inv,
        "inventoryDigest": doc_hash(inv),
    }


def change(
    db: StateDB, member: str, job_id: str, operation: str, apply: Callable[[Doc], Doc]
) -> Doc:
    binding, until = authorized(db, member, job_id, operation)
    with db.transaction():
        fence(db, member, binding, until)
        result = apply(load(db, job_id))
        fence(db, member, binding, until)
        return result


def write_file(
    db: StateDB,
    member: str,
    job_id: str,
    path: str,
    text: str | None,
    prior: str | None,
    key: str | None = None,
) -> Doc:
    def apply(data: Doc) -> Doc:
        fingerprint = doc_hash([job_id, path, text, prior])
        if key:
            row = db.query_one(
                "SELECT digest,result FROM studio_edits WHERE member=? AND request_key=?",
                (member, key),
            )
            if row:
                if fingerprint != row["digest"]:
                    raise fail(409, "idempotency_conflict")
                saved: Doc = json.loads(row["result"])
                return saved
        if data["job"]["state"] != "drafting":
            raise fail(409, "submission_sealed")
        source = data["source"]
        check_edit(path, data["signedManifest"]["manifest"]["filePolicy"], source)
        old = digest(source[path].encode()) if path in source else None
        if old != prior:
            raise fail(409, "stale_file")
        if text is None:
            if old is None:
                raise fail(404, "not_found")
            del source[path]
        else:
            source[path] = text
        inv = inventory(source)
        data["draftRevision"] += 1
        save(db, data)
        result = {"draftRevision": data["draftRevision"], "inventoryDigest": doc_hash(inv)}
        if key:
            db.execute(
                "INSERT INTO studio_edits VALUES (?,?,?,?)",
                (member, key, fingerprint, json.dumps(result)),
            )
        return result

    return change(db, member, job_id, "draft", apply)


def finalize(db: StateDB, member: str, job_id: str, request: Finalize) -> Doc:
    def apply(data: Doc) -> Doc:
        request_hash = doc_hash(request.model_dump())
        prior = db.query_one(
            "SELECT digest,job FROM studio_requests WHERE member=? AND request_key=?",
            (member, request.idempotencyKey),
        )
        if prior and (prior["digest"] != request_hash or prior["job"] != job_id):
            raise fail(409, "idempotency_conflict")
        spec = request.model_dump(exclude={"idempotencyKey"})
        archive = db.query_one(
            "SELECT content FROM studio_attempts WHERE job=? AND submission=?",
            (job_id, request.submissionId),
        )
        if archive:
            old = unpack(job_id, archive["content"])
            if old["finalize"] != spec:
                raise fail(409, "stale_submission")
            db.execute(
                "INSERT OR IGNORE INTO studio_requests VALUES (?,?,?,?)",
                (member, request.idempotencyKey, request_hash, job_id),
            )
            receipt_result: Doc = old["signedReceipt"]
            return receipt_result
        if "signedReceipt" in data:
            if data["finalize"] != spec:
                raise fail(409, "stale_submission")
        else:
            receipt = seal(data, request, member)
            data["signedReceipt"], data["finalize"] = receipt, spec
            data["job"].update(state="submitted", latestReceiptId=receipt["receipt"]["receiptId"])
            db.execute(
                "INSERT INTO studio_outbox(submission,job) VALUES (?,?)",
                (request.submissionId, job_id),
            )
            save(db, data)
        db.execute(
            "INSERT OR IGNORE INTO studio_requests VALUES (?,?,?,?)",
            (member, request.idempotencyKey, request_hash, job_id),
        )
        result: Doc = data["signedReceipt"]
        return result

    return change(db, member, job_id, "submit", apply)


def revise(db: StateDB, member: str, job_id: str, parent: str) -> Doc:
    def apply(data: Doc) -> Doc:
        job = data["job"]
        if parent == data.get("parentSubmissionId") and job["state"] == "drafting":
            return {"submissionId": job["currentSubmissionId"]}
        if job["state"] not in ("validation_rejected", "preview_requested") or (
            job["currentSubmissionId"] != parent
        ):
            raise fail(409, "stale_submission")
        db.execute(
            "INSERT INTO studio_attempts VALUES (?,?,?)", (job_id, parent, pack(job_id, data))
        )
        data.update(parentSubmissionId=parent, draftRevision=1)
        for field in ("signedReceipt", "validationEnvelope", "validation", "finalize"):
            data.pop(field, None)
        job.update(state="drafting", currentSubmissionId=new_id())
        save(db, data)
        return {"submissionId": job["currentSubmissionId"]}

    return change(db, member, job_id, "draft", apply)


def playable(
    db: StateDB,
    member: str,
    job_id: str,
    submission: str | None = None,
    artifact: str | None = None,
) -> Doc:
    binding, until = authorized(db, member, job_id, "preview")
    data = load(db, job_id)
    if data["job"]["state"] != "preview_requested":
        raise fail(409, "preview_pending")
    if submission is not None and (
        submission != data["job"]["currentSubmissionId"]
        or artifact != data["validation"]["artifactDigest"]
    ):
        raise fail(409, "stale_submission")
    url = host.preview(binding, data)
    with db.transaction():
        fence(db, member, binding, until)
        if load(db, job_id)["job"]["currentSubmissionId"] != data["job"]["currentSubmissionId"]:
            raise fail(409, "stale_submission")
    return {"previewUrl": url}


def release_state(db: StateDB, member: str, job_id: str) -> Doc:
    binding, until = authorized(db, member, job_id, "context")
    data = load(db, job_id)
    if data["job"]["state"] != "preview_requested":
        raise fail(409, "preview_pending")
    answer = host.release_state(binding, data)
    with db.transaction():
        fence(db, member, binding, until)
        if load(db, job_id)["job"]["currentSubmissionId"] != data["job"]["currentSubmissionId"]:
            raise fail(409, "stale_submission")
    return answer
