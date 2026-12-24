"""Private, owner-bound projects and atomic submission intake for Meadowbrook."""

import hashlib
import json
import time
from collections.abc import Callable
from typing import Literal

from forge_api.services import studio_host as host
from forge_api.services.errors import ApiError
from forge_api.services.state import StateDB, register_schema
from forge_api.services.studio_contract import (
    PROJECT_TYPES,
    Doc,
    DraftState,
    Finalize,
    ProjectPins,
    ProjectType,
    Starter,
    check_draft,
    check_edit,
    digest,
    doc_hash,
    fail,
    game_consumer,
    inventory,
    new_id,
    pack,
    seal,
    start_job,
    starter_for,
    unpack,
    validate_path,
)
from forge_api.services.studio_references import game_references

_JOB_COLUMNS = """id TEXT PRIMARY KEY, member TEXT NOT NULL, property TEXT NOT NULL,
    epoch TEXT NOT NULL, content BLOB NOT NULL, project_type TEXT NOT NULL DEFAULT 'greeting',
    UNIQUE(member,property,epoch,project_type)"""

register_schema(
    "creator_studio_v1",
    [
        """CREATE TABLE IF NOT EXISTS studio_links (
        member TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, property TEXT NOT NULL,
        epoch TEXT NOT NULL, binding TEXT NOT NULL)""",
        f"CREATE TABLE IF NOT EXISTS studio_jobs ({_JOB_COLUMNS})",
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


register_schema(
    "studio_connector_limits_v1",
    [
        """CREATE TABLE IF NOT EXISTS studio_connector_usage (
            member TEXT NOT NULL, action TEXT NOT NULL, used_at INTEGER NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS studio_usage_by_member "
        "ON studio_connector_usage(member,action,used_at)",
        "CREATE INDEX IF NOT EXISTS studio_usage_expiry ON studio_connector_usage(action,used_at)",
    ],
)

register_schema(
    "studio_product_requests_v1",
    [
        """CREATE TABLE IF NOT EXISTS studio_product_requests (
            member TEXT NOT NULL, property TEXT NOT NULL, epoch TEXT NOT NULL,
            project_type TEXT NOT NULL, project_id TEXT NOT NULL UNIQUE,
            PRIMARY KEY(member,property,epoch,project_type))""",
    ],
)


def count_connector_use(db: StateDB, member: str, action: Literal["edit", "finalize"]) -> None:
    """Called inside the Studio write transaction, after replay checks."""
    limit, seconds = (30, 60) if action == "edit" else (10, 86400)
    now = int(time.time())
    db.execute(
        "DELETE FROM studio_connector_usage WHERE action=? AND used_at<=?", (action, now - seconds)
    )
    row = db.query_one(
        "SELECT COUNT(*) AS n, MIN(used_at) AS oldest FROM studio_connector_usage "
        "WHERE member=? AND action=?",
        (member, action),
    )
    if row and row["n"] >= limit:
        retry = max(1, row["oldest"] + seconds - now)
        raise ApiError(
            429,
            {"error": "creator_rate_limited", "retryAfter": retry},
            headers={"Cache-Control": "no-store", "Retry-After": str(retry)},
        )
    db.execute("INSERT INTO studio_connector_usage VALUES (?,?,?)", (member, action, now))


def connect(db: StateDB, member: str, code: str) -> None:
    hashed = hashlib.sha256(code.encode()).hexdigest()
    if db.query_one("SELECT 1 FROM studio_handoffs WHERE digest=?", (hashed,)):
        raise fail(409, "handoff_used")
    answer = host.redeem(code)
    binding = {k: answer[k] for k in ("subjectRef", "propertyRef", "ownerEpoch")}
    if "blklot" in answer:
        binding["blklot"] = answer["blklot"]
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


def stored_type_column(db: StateDB) -> str:
    columns = db.query_all("PRAGMA table_info(studio_jobs)")
    return "project_type" if any(c["name"] == "project_type" for c in columns) else "'greeting'"


def prepare_project_jobs(db: StateDB) -> None:
    """Upgrade the original one-job-per-parcel index inside the caller's write transaction."""
    db.execute(f"CREATE TABLE studio_jobs_typed ({_JOB_COLUMNS})")
    db.execute(
        "INSERT INTO studio_jobs_typed (id,member,property,epoch,content) "
        "SELECT id,member,property,epoch,content FROM studio_jobs"
    )
    db.execute("DROP TABLE studio_jobs")
    db.execute("ALTER TABLE studio_jobs_typed RENAME TO studio_jobs")


def project_info(job_id: str, project_type: str) -> Doc:
    profile = PROJECT_TYPES.get(project_type)
    return {
        "jobId": job_id,
        "projectType": project_type,
        "label": profile.label if profile else project_type,
    }


def installed_package(property_id: str, profile: ProjectType) -> tuple[Starter, Doc]:
    if profile.build_check == "multiplayerBuild" and profile.plugin_id:
        from forge_api.services.studio_multiplayer import installed

        return installed(property_id, profile.plugin_id)
    starter = starter_for(property_id, profile)
    evidence = {}
    if profile.plugin_id == "signal-run":
        evidence["authorReferences"] = game_references(starter, profile)
        evidence["gameConsumer"] = game_consumer(starter).model_dump()
    return starter, evidence


def property_name(binding: Doc) -> str:
    lot = binding.get("blklot", host.LOT)
    return "84 Meadowbrook Dr" if lot == host.LOT else "Parcel " + str(lot)


def overview(db: StateDB, member: str, *, include_catalog: bool = True) -> Doc:
    binding = binding_for(db, member)
    until = host.recheck(binding, "context")
    with db.transaction():
        fence(db, member, binding, until)
        type_column = stored_type_column(db)
        rows = db.query_all(
            f"SELECT id,{type_column} AS project_type FROM studio_jobs "
            "WHERE member=? AND property=? AND epoch=? "
            "ORDER BY rowid",
            (member, binding["propertyRef"], binding["ownerEpoch"]),
        )
        projects = [project_info(row["id"], row["project_type"]) for row in rows]
        result = {
            "propertyName": property_name(binding),
            "jobIds": [r["id"] for r in rows],
            "projects": projects,
        }
        if not include_catalog:
            return result
        if binding.get("blklot", host.LOT) != host.LOT:
            result["blklot"] = binding["blklot"]
        existing = {row["project_type"] for row in rows}
        options = []
        for key, profile in PROJECT_TYPES.items():
            if (
                profile.release is None
                or key in existing
                or (profile.assign_product and not host.product_reservations_enabled())
            ):
                continue
            try:
                starter, _ = installed_package(binding["propertyRef"], profile)
            except ApiError as exc:
                if exc.payload.get("error") in {
                    "starter_unavailable",
                    "property_outside_pilot",
                    "project_reference_unavailable",
                    "game_package_unavailable",
                }:
                    continue
                raise
            options.append(
                {
                    "id": key,
                    "label": profile.label,
                    "pins": ProjectPins(
                        template=starter.template, validationProfile=starter.validationProfile
                    ).model_dump(),
                }
            )
        fence(db, member, binding, until)
    return {**result, "projectTypes": options}


def create(
    db: StateDB,
    member: str,
    brief: str,
    project_type: str = "greeting",
    expected: ProjectPins | None = None,
) -> Doc:
    binding = binding_for(db, member)
    profile = PROJECT_TYPES.get(project_type)
    if (
        profile is None
        or profile.release is None
        or (profile.assign_product and not host.product_reservations_enabled())
    ):
        raise fail(422, "unsupported_project_type")
    return _create(db, member, binding, brief, project_type, profile, expected, actor=member)


def stage_private_game(db: StateDB, member: str, anchor_job: str, expected: ProjectPins) -> Doc:
    """Operator-only provisioning from an existing private greeting; no HTTP or MCP entry."""
    binding, until = authorized(db, member, anchor_job, "context")
    with db.transaction():
        fence(db, member, binding, until)
        if load(db, anchor_job).get("projectType", "greeting") != "greeting":
            raise fail(409, "greeting_anchor_required")
    profile = PROJECT_TYPES["signal-run"]._replace(release=expected)
    return _create(
        db,
        member,
        binding,
        "Signal Run",
        "signal-run",
        profile,
        expected,
        actor="studio-staging-operator",
    )


def _create(
    db: StateDB,
    member: str,
    binding: Doc,
    brief: str,
    project_type: str,
    profile: ProjectType,
    expected: ProjectPins | None,
    *,
    actor: str,
) -> Doc:
    until = host.recheck(binding, "draft")
    args = (member, binding["propertyRef"], binding["ownerEpoch"])

    def existing_job(type_column: str) -> str | None:
        row = db.query_one(
            "SELECT id FROM studio_jobs WHERE member=? AND property=? "
            f"AND epoch=? AND {type_column}=?",
            (*args, project_type),
        )
        if not row:
            return None
        job_id: str = row["id"]
        if expected:
            manifest = load(db, job_id)["signedManifest"]["manifest"]
            if any(manifest[k] != v for k, v in expected.model_dump().items()):
                raise fail(409, "project_profile_changed")
        return job_id

    with db.transaction():
        fence(db, member, binding, until)
        if (job_id := existing_job(stored_type_column(db))) is not None:
            return {"jobId": job_id}
        starter, evidence = installed_package(binding["propertyRef"], profile)
        if expected and (
            expected.template != starter.template
            or expected.validationProfile != starter.validationProfile
        ):
            raise fail(409, "project_profile_changed")
        project_id = new_id()
        if profile.assign_product:
            coords = (*args, project_type)
            db.execute(
                "INSERT INTO studio_product_requests VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING",
                (*coords, project_id),
            )
            reserved = db.query_one(
                """SELECT project_id FROM studio_product_requests
                WHERE member=? AND property=? AND epoch=? AND project_type=?""",
                coords,
            )
            if reserved is None:
                raise fail(503, "studio_product_unavailable")
            project_id = reserved["project_id"]

    # Persist the retry key before calling the host. The host returns the same assignment
    # after concurrent requests for the same project or a lost reply.
    product_id = (
        host.reserve_product(binding, project_id, member) if profile.assign_product else None
    )
    with db.transaction():
        fence(db, member, binding, until)
        type_column = stored_type_column(db)
        if (job_id := existing_job(type_column)) is not None:
            if product_id is not None:
                manifest = load(db, job_id)["signedManifest"]["manifest"]
                if (manifest["projectId"], manifest.get("marketplaceProductId")) != (
                    project_id,
                    product_id,
                ):
                    raise fail(503, "invalid_studio_product")
            return {"jobId": job_id}
        tenant = "owner-" + hashlib.sha256(binding["subjectRef"].encode()).hexdigest()
        data = start_job(
            starter,
            actor,
            tenant,
            binding["ownerEpoch"],
            brief,
            project_id=project_id,
            product_id=product_id,
        )
        data.update(projectType=project_type, **evidence)
        job_id = data["job"]["jobId"]
        values = (job_id, *args, pack(job_id, data))
        if project_type == "greeting":
            db.execute(
                "INSERT INTO studio_jobs (id,member,property,epoch,content) VALUES (?,?,?,?,?)",
                values,
            )
        else:
            if type_column != "project_type":
                prepare_project_jobs(db)
            db.execute(
                "INSERT INTO studio_jobs (id,member,property,epoch,content,project_type) "
                "VALUES (?,?,?,?,?,?)",
                (*values, project_type),
            )
        fence(db, member, binding, until)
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
    inv = inventory(data["source"], data["signedManifest"]["manifest"]["limits"])
    return {
        "projectType": data.get("projectType", "greeting"),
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


def archived_submission(db: StateDB, job_id: str, submission: str) -> Doc:
    row = db.query_one(
        "SELECT content FROM studio_attempts WHERE job=? AND submission=?", (job_id, submission)
    )
    if not row:
        raise fail(404, "not_found")
    return unpack(job_id, row["content"])


def submission_status(db: StateDB, member: str, job_id: str, submission: str | None = None) -> Doc:
    """Edit coordinates for a known, owner-bound job. Excludes source and brief."""

    def describe(data: Doc) -> Doc:
        current = data["job"]["currentSubmissionId"]
        if submission is not None and submission != current:
            data = archived_submission(db, job_id, submission)
        job = data["job"]
        inv = inventory(data["source"], data["signedManifest"]["manifest"]["limits"])
        result = {
            "jobId": job_id,
            "submissionId": job["currentSubmissionId"],
            "manifestDigest": job["manifestDigest"],
            "expectedBaseRevisionId": data["signedManifest"]["manifest"]["base"]["revisionId"],
            "expectedDraftRevision": data["draftRevision"],
            "expectedInventoryDigest": doc_hash(inv),
            "state": job["state"],
            "current": job["currentSubmissionId"] == current,
            "files": inv["files"],
        }
        if "signedReceipt" in data:
            result["signedReceipt"] = data["signedReceipt"]
        if "validation" in data:
            result["validation"] = data["validation"]
        if (
            host.marketplace_reviews_enabled()
            and data.get("validation", {}).get("status") == "passed"
            and data.get("signedReceipt", {}).get("receipt", {}).get("submittedBy") == member
            and ("gameConsumer" in data or "marketplaceDraftId" in data)
        ):
            if not result["current"]:
                result["lookupMarketplaceDraft"] = True
            if "marketplaceDraftId" in data:
                result["marketplaceReview"] = {
                    "draftId": data["marketplaceDraftId"],
                    "jobId": job_id,
                    "projectId": data["signedManifest"]["manifest"]["projectId"],
                    "submissionId": job["currentSubmissionId"],
                    "artifactDigest": data["validation"]["artifactDigest"],
                    "resultDigest": data["validationEnvelope"]["resultDigest"],
                }
        return result

    return change(db, member, job_id, "draft", describe)


def read_source_file(
    db: StateDB, member: str, guard: DraftState, path: str, prior: str, offset: int
) -> Doc:
    """Return one UTF-8 page from the exact source version the owner selected."""

    def read_page(data: Doc) -> Doc:
        source = data["source"]
        inv = inventory(source, data["signedManifest"]["manifest"]["limits"])
        check_draft(data, guard, inv)
        validate_path(path)
        if path not in source:
            raise fail(404, "file_not_found")
        raw = source[path].encode("utf-8")
        actual = digest(raw)
        if actual != prior:
            raise fail(409, "stale_file")
        if not 0 <= offset <= len(raw) or (offset < len(raw) and raw[offset] & 0xC0 == 0x80):
            raise fail(422, "invalid_offset")
        limit = min(32768, data["signedManifest"]["manifest"]["limits"]["maxReadBytes"])
        end = min(offset + limit, len(raw))
        # Resume at the first byte of a full Unicode code point.
        while offset < end < len(raw) and raw[end] & 0xC0 == 0x80:
            end -= 1
        if end == offset and offset < len(raw):
            raise fail(413, "read_limit")
        return {
            "path": path,
            "digest": actual,
            "totalBytes": len(raw),
            "offsetBytes": offset,
            "nextOffsetBytes": end if end < len(raw) else None,
            "text": raw[offset:end].decode("utf-8"),
        }

    return change(db, member, guard.jobId, "draft", read_page)


def write_file(
    db: StateDB,
    member: str,
    job_id: str,
    path: str,
    text: str | None,
    prior: str | None,
    key: str | None = None,
    *,
    guard: DraftState | None = None,
) -> Doc:
    def apply(data: Doc) -> Doc:
        edit: list[object] = [job_id, path, text, prior]
        if guard is not None:
            edit.append(guard.model_dump())
        fingerprint = doc_hash(edit)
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
        if guard is not None:
            check_draft(
                data, guard, inventory(source, data["signedManifest"]["manifest"]["limits"])
            )
            count_connector_use(db, member, "edit")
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
        inv = inventory(source, data["signedManifest"]["manifest"]["limits"])
        data["draftRevision"] += 1
        save(db, data)
        result = {"draftRevision": data["draftRevision"], "inventoryDigest": doc_hash(inv)}
        if guard is not None:
            result.update(path=path, deleted=text is None)
            if text is not None:
                encoded = text.encode("utf-8")
                result.update(digest=digest(encoded), bytes=len(encoded))
        if key:
            db.execute(
                "INSERT INTO studio_edits VALUES (?,?,?,?)",
                (member, key, fingerprint, json.dumps(result)),
            )
        return result

    return change(db, member, job_id, "draft", apply)


def finalize(
    db: StateDB,
    member: str,
    job_id: str,
    request: Finalize,
    *,
    channel: Literal["studio", "mcp"] = "studio",
    staging_starter: bool = False,
) -> Doc:
    def apply(data: Doc) -> Doc:
        actor = member
        if staging_starter:
            actor = "studio-staging-operator"
            manifest = data["signedManifest"]["manifest"]
            if (
                data.get("projectType") != "signal-run"
                or data["job"]["createdBy"] != actor
                or data["draftRevision"] != 1
                or "parentSubmissionId" in data
                or channel != "studio"
                or manifest["base"]["inventoryDigest"] != doc_hash(inventory(data["source"]))
                or data.get("signedReceipt", {}).get("receipt", {}).get("submittedBy", actor)
                != actor
            ):
                raise fail(409, "pristine_staged_game_required")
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
            if data["job"]["state"] != "drafting":
                raise fail(409, "submission_sealed")
            if channel == "mcp":
                count_connector_use(db, member, "finalize")
            receipt = seal(data, request, actor, channel)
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


def revise(
    db: StateDB,
    member: str,
    job_id: str,
    parent: str,
    *,
    parent_kind: Literal["validated", "rejected"] | None = None,
) -> Doc:
    def apply(data: Doc) -> Doc:
        job = data["job"]
        replay = parent == data.get("parentSubmissionId")
        if not replay and job["currentSubmissionId"] != parent:
            raise fail(409, "stale_submission")
        if parent_kind:
            previous = data
            if replay:
                row = db.query_one(
                    "SELECT content FROM studio_attempts WHERE job=? AND submission=?",
                    (job_id, parent),
                )
                if not row:
                    raise fail(409, "stale_submission")
                previous = unpack(job_id, row["content"])
            if parent_kind == "rejected" and previous["job"]["state"] != "validation_rejected":
                raise fail(409, "owner_update_required")
            if parent_kind == "validated" and (
                previous["job"]["state"] != "preview_requested"
                or previous.get("validation", {}).get("status") != "passed"
                or not previous.get("signedReceipt")
            ):
                raise fail(409, "validated_parent_required")
        if replay:
            return {"submissionId": job["currentSubmissionId"]}
        if job["state"] not in ("validation_rejected", "preview_requested"):
            raise fail(409, "stale_submission")
        db.execute(
            "INSERT INTO studio_attempts VALUES (?,?,?)", (job_id, parent, pack(job_id, data))
        )
        data.update(parentSubmissionId=parent, draftRevision=1)
        for field in (
            "signedReceipt",
            "validationEnvelope",
            "validation",
            "finalize",
            "marketplaceDraftId",
            "marketplaceListingDigest",
            "distributionConsent",
        ):
            data.pop(field, None)
        job.update(state="drafting", currentSubmissionId=new_id())
        save(db, data)
        return {"submissionId": job["currentSubmissionId"]}

    return change(db, member, job_id, "draft", apply)


def check_preview_target(data: Doc, submission: str | None, artifact: str | None) -> None:
    if data["job"]["state"] != "preview_requested":
        raise fail(409, "preview_pending")
    if "gameConsumer" in data:
        from forge_api.services.studio_validation import verify

        if submission is None or artifact is None:
            raise fail(409, "stale_submission")
        result = verify(data, data["validationEnvelope"])
        if result["status"] != "passed" or result["artifactDigest"] != artifact:
            raise fail(409, "stale_submission")
    if submission is not None and (
        submission != data["job"]["currentSubmissionId"]
        or artifact != data["validation"]["artifactDigest"]
    ):
        raise fail(409, "stale_submission")


def playable(
    db: StateDB,
    member: str,
    job_id: str,
    submission: str | None = None,
    artifact: str | None = None,
) -> Doc:
    binding, until = authorized(db, member, job_id, "preview")
    data = load(db, job_id)
    check_preview_target(data, submission, artifact)
    fence(db, member, binding, until)
    url = host.preview(binding, data)
    with db.transaction():
        fence(db, member, binding, until)
        if load(db, job_id)["job"]["currentSubmissionId"] != data["job"]["currentSubmissionId"]:
            raise fail(409, "stale_submission")
    return {"previewUrl": url}


def release_state(
    db: StateDB, member: str, job_id: str, *, expected_submission: str | None = None
) -> Doc:
    binding, until = authorized(db, member, job_id, "context")
    data = load(db, job_id)
    current = data["job"]["currentSubmissionId"]
    if expected_submission is not None and current != expected_submission:
        raise fail(409, "stale_submission")
    if data["job"]["state"] != "preview_requested":
        raise fail(409, "preview_pending")
    answer = host.release_state(binding, data)
    if data.get("signedReceipt", {}).get("receipt", {}).get("submittedBy") != member:
        answer.pop("marketplaceDraftAvailable", None)
    with db.transaction():
        fence(db, member, binding, until)
        if load(db, job_id)["job"]["currentSubmissionId"] != data["job"]["currentSubmissionId"]:
            raise fail(409, "stale_submission")
    return answer
