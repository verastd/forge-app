# Private creator job and submission receipt

**Proposed v1 for review by Forge App, private Forge and Multyverz.** A job records work an owner authorized on a specific project and property. A submission receipt records which source bytes Forge App accepted for validation. An author can close Claude, reopen Studio and retrieve the same receipt through an authorized session. The private validator issues its own result. Multyverz issues the preview and placement receipts.

The JSON Schema defines five wire documents. The synthetic fixture contains an example of each, one unchanged file, one replacement with Unicode and CRLF, one deletion, and detached signatures. [Wire schema](studio.schema.json) · [Interoperability vectors](vectors.json)

For the deployed staging revision, owner release controls and private submission updates, see the [Meadowbrook integration guide](meadowbrook-integration.md#staging-baseline).

| Document | Producer and lifetime | What the consumer can rely on |
| --- | --- | --- |
| `job` | Forge App on an explicit Studio create action. The project ID survives revisions. | The current attempt and state at `stateRevision`. A missing current submission or receipt means none is linked. An `awaiting_context` job may lack a manifest. Every execution-ready job has one. |
| `signedManifest` | Forge App when the owner confirms the brief and the trusted inputs are complete. Immutable. | Signed intent, tenant, project, job, property, ownership epoch, starter or approved revision, pinned SDK/template, host policy, context and asset-rights inventories, acceptance profile, exact editing rules and resource limits. A changed requirement or base creates a successor job and manifest. |
| `inventory` | Forge App on draft status and seal. | Every materialized file, including inherited files, in ascending canonical path order. The digest covers the complete list. |
| `finalize` | Studio or the consented Claude grant. | All expected versions and the server-reported inventory the actor wants to seal. Fetch these from draft status. The server derives the actor from the credential. |
| `signedReceipt` | Forge App on committed finalization. Immutable. | Exact job, property epoch, submitted attempt, actor, channel, manifest, base, file inventory, file count, raw bytes and validation profile as accepted at `sealedAt`. A correction gets a fresh submission ID and `parentSubmissionId`. |

Reserve `submissionId` at begin and use it throughout the draft, finalization and run history. `receiptId` identifies the immutable acceptance record. `submissionDigest` names the exact job inputs across delivery retries. Its preimage includes the tenant, project, job, base, manifest and complete inventory. A run has a separate ID and attempt counter. Store optional fields by omission. Service responses carry the API envelope's `schemaVersion`, `ok`, structured data or a redacted error and correlation ID. The five schema branches describe the data exchanged inside that envelope.

### Authority and private storage

The authenticated Studio owner creates a job. For each read, write, finalize, replay and export, establish the subject and tenant server-side, check creator enablement and suspension, then check the current Multyverz property decision and source rights. Resolve the opaque, network-namespaced property ID and owner epoch from that authority. Persist its evidence reference, action, epoch, observation and expiry privately. A job locator may be shared without conveying permission. An existing contributor grant keeps its `forge.tasks` ceiling.

For MCP, verify the token, resource, effective grant and expiry at call time. Reading requires `forge.creator.read` and `context.read`. Begin, replace and delete require `forge.creator.submit` and `draft.write`. Finalize requires `forge.creator.submit` and `validate.request`. Apply the same service checks to browser writes through the CSRF-protected BFF. Keep creation, source export and placement approval in the authorized Studio UI. A transfer ends property-derived access and invalidates pending approvals. Source rights follow their own recorded policy. A buyer receives no access to earlier private source through the parcel ID.

Scope metadata, unique keys, lookup, blob fetch and queues by tenant. Store source bytes privately by verified digest, with access checked through the project even when stored bytes are deduplicated. Use opaque pinned resource IDs for context, templates, SDKs, licenses, asset inventories and validation profiles. Their revision and digest come from the owning service and bind the exact retrievable representation. `hostPolicy` pins host compatibility and deployment rules. Only the synthetic fixture uses digest inputs of the form `fixture pin <id>`. Production issuers attest actual private objects.

### Exact bytes

1. Decode JSON as strict UTF-8. Reject duplicate members, unpaired surrogates, unknown fields and out-of-schema values before use. Timestamps are UTC instants at whole seconds. Integer values must be nonnegative safe integers with plain decimal spelling. Reject negative zero, fractions and exponents. Producers emit the declared type and version.
2. Let `C(x)` be the UTF-8 bytes of compact canonical JSON. Sort object keys by ascending ASCII bytes (all schema keys are ASCII), recurse at every level, preserve array order and emit no whitespace, BOM or trailing newline. Emit literal Unicode scalars without normalization. Escape quotes and backslashes, use the short JSON escapes for backspace, tab, LF, form feed and CR, and lowercase four-digit Unicode escapes for other U+0000–001F controls. Leave slash unescaped. This is the JCS-compatible subset used by these records. For arrays representing sets, producers emit unique values in lexical order; acceptance criteria retain the owner's order.
3. `sha256:` followed by 64 lowercase hex digits denotes SHA-256. Hash source files over their raw UTF-8 bytes; byte lengths include CRLF and multibyte characters. Hash `C(inventory)`, `C(manifest)`, `C(finalize)`, `C(submission)` and `C(receipt)` for their corresponding digests. Each object includes its exact versioned `type` domain. Take the manifest, submission and receipt bodies from their explicitly named fields in the fixture. No digest or signature envelope wraps its own preimage.
4. Proposed interservice signature is Ed25519 over `C(manifest)` or `C(receipt)`. Encode 64 signature bytes as canonical unpadded base64url. Verify using the trusted issuer, signed key ID and permitted signing purpose for this environment, independently recompute the digest, and cross-check the IDs, profile and epoch with the expected job. Every printed digest or ID is a comparison value. Select keys from the verifier's trust store. Historic verification, key revocation and quarantine policy require operator agreement before rollout. The fixture contains only a disposable public verification key.

### Draft and finalization

Begin from the signed starter inventory for a new project or the pinned approved source revision for an edit. A correction may start with the sealed parent's source while retaining the approved base precondition. Replace a whole file only when its prior digest matches, and create one only when the path is absent. Delete a permitted file only when its prior digest matches, then overlay a tombstone. A successful change increments the draft revision, including deletions, and returns the file outcome, current inventory digest and missing required paths. Read ranges use UTF-8 byte offsets at scalar boundaries.

For the proposed text-only pilot, paths are ASCII relative POSIX names, case-preserved and case-insensitively unique. Check root boundaries by whole segments. Reject reserved device names, trailing dots/spaces, dot-prefixed or traversal segments, percent encodings, separators other than slash, symlinks, file/directory conflicts and protected policy paths. This conservative path profile leaves all valid Unicode available inside file contents. Validate the path, allowed extension, actual source type and policy at write and again at materialization. Enforce the lesser of signed limits and service caps. Pilot ceilings are 48 KiB per file, 50 files, 512 KiB total, 32 KiB per read and 256 KiB per serialized MCP request. Enforce shared account/tenant quotas before allocation and finalization. Unchanged base files still count toward the aggregate.

**Commit sequence**

1. Authenticate and authorize the action and subject's access to this particular job. Look up the idempotency key scoped to tenant, actor and operation. A stored matching request digest returns its exact original result after current authorization. Changed input under the same key returns `409 idempotency_conflict`.
2. Verify immutable object bytes and lengths in private storage. In the metadata transaction fence against changed entitlement epoch or expired decision, cancellation, active base, manifest, draft revision, inventory digest, missing files and quota. A stale ownership observation requires a fresh decision. Authority outage leaves the draft intact.
3. Seal at most once per tenant/submission ID. Commit the inventory references, signed receipt, idempotency result, job event, state transition and validation outbox item in the same transaction. A lost response after commit returns the same persisted bytes and timestamp. A new key for the same already-sealed attempt returns that receipt only for the same actor and matching original preconditions. A different request conflicts. A crash before commit leaves the draft open. Collect unreferenced objects only after a grace period and a live-reference check.
4. Deliver the committed event at least once to private Forge. Include event ID, tenant/project/job/submission/receipt IDs, property and epoch, expected base, manifest/inventory/submission digests, pinned SDK/context/profile, run attempt and correlation ID. Resolve short-lived read access on an authenticated back channel. Within the tenant and sealed submission ID, the validator deduplicates by submission digest, profile revision and run attempt, rechecks authority and hashes, and persists its independent signed evidence. A repeated delivery preserves the existing run. A worker restart may acquire a new fence for that run.

### State and recovery

| Observed event | Job projection |
| --- | --- |
| Waiting for authority/context, then manifest issued | `awaiting_context` → `ready` |
| Submission begun, then seal committed | `drafting` → `submitted` |
| Fenced validator run starts | `validating` |
| Invalid source or infrastructure failure | `validation_rejected` or `validation_unavailable`. Corrected source creates a linked attempt. A permitted infrastructure retry uses the same sealed input. |
| Verified passing evidence, then scoped host preview receipt | `preview_requested` → `preview_ready` |
| Owner reviews candidate, confirms exact digest and expected pin | `awaiting_approval` → `activation_pending` |
| Multyverz confirms the committed scoped pin | `active` |
| Cancel, unresolved expiry, authority revoke or superseding manifest | `cancelled`, `expired`, `revoked` or `superseded` |

Advance state only with a durable, deduplicated event for the expected job revision, attempt, ownership epoch and current run. Terminal attempts remain in history. Reconcile delayed worker or host replies by authenticated readback. A host rollback appends an event recording the actual new pin. It leaves the original submission receipt available under the retention and access policy.

### Review vectors

Run `node verify-vectors.mjs` from this directory to check the byte and signature identities in the fixture. The two materialized files total 60 bytes. The unchanged stylesheet is included, the deleted stylesheet is absent, and converting CRLF to LF changes the inventory digest. The brief and receipt mutation cases fail signature verification. [Offline verifier](verify-vectors.mjs)

The remaining named cases specify integration expectations for the eventual service. Starting from the fixture and a valid current grant, replay the request after a dropped response, then retry with a fresh key. Both must recover the original receipt with one outbox item. On the same key change the expected inventory; on a fresh key decrement the pre-seal draft revision. Expect `409 idempotency_conflict` and `409 stale_draft` respectively. On an open draft add `src/MAIN.js` beside `src/main.js`, or delete the required entry and submit the recomputed digest. Expect `422 invalid_path` and `422 missing_deliverables`. For the CRLF case use the old inventory digest and current revision. Expect `409 stale_inventory` and an open draft.

For an unrelated principal with a valid grant, an exact job ID returns the same `404 not_found` as an unknown ID. Replay a successful request with an invalidated token and expect `401 invalid_token`. With a valid token and previously associated subject, advance the known owner epoch or make entitlement unavailable; expect `403 entitlement_revoked` or retryable `503 entitlement_unavailable`. Each denial publishes zero new work. Validation of the schema and vectors exercises the contract's wire and digest rules. These authorization, transaction and host outcomes need running services.

**Decisions before freezing v1.** Multyverz must agree on the property namespace, ownership freshness and transfer fence, pinned context/rights and host policy format. Private Forge must agree on accepted SDK/profile revisions, key trust/rotation, materialized inventory and retry fencing. Forge App and the operators must name retention/erasure windows, key custody, storage and outbox owners, shared quotas and recovery budgets. Preserve idempotency results beyond the draft lifetime plus the supported retry window. Deployment requires renewed authority checks and a separate owner action at the host boundary.
