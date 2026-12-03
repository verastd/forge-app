# Meadowbrook pilot integration

Forge App receives the host's one-time parcel handoff at `POST /studio/handoff`. The host submits a top-level HTML form from its configured HTTPS origin with the opaque `code`. Forge drops the code from the URL, keeps it in a short-lived HTTP-only cookie, and shows the signed-in Forge account before the user chooses **Connect this property**. The Forge server redeems the code once. The parcel ID and the account come from Multyverz. Forge associates the verified host subject with one signed-in Forge account.

The Studio UI is `/studio`. Its same-origin BFF and private API use `/bff/studio` and `/api/studio`. The pilot is scoped to host lot `7247028`, Upland mainnet property `79520532643411`. The host's opaque property reference and owner epoch identify each private project. A fresh host check is required for every owner operation.

The sealed worker delivery contains exactly `signedManifest`, `signedReceipt`, `inventory`, and `files`. The last maps canonical paths to standard padded Base64 of the exact UTF-8 bytes. The private job status shows a playable link only after a verified validation result and a matching, authorized Multyverz preview response.


## Read a Studio brief through the connector

With `creator_studio` and the existing connector enabled, the OAuth server advertises `forge.creator.read`. A GitHub-signed-in Studio owner can grant that scope to a compatible MCP client. Register a new client with `scope=forge.creator.read`, then explicitly request the same scope on the PKCE authorization request. Registration without a scope retains the contributor-only client ceiling. The consent screen lists the private job and brief permissions. Previously registered task-only clients need a new registration for creator access. An authorization request without a scope requests only `forge.tasks`.

After consent, use `creator_list_jobs` to choose the job, then `creator_get_job_manifest` to read its signed brief and requirements. Each call checks the signed-in member's property link, owner epoch and current Multyverz authority. Task and creator permissions can be requested together. Each distinct scope set appears as a separate revocable grant in Connected Agents. Disabling the Studio flag stops access and refresh for grants that include creator access.

## Edit and submit an existing draft through the connector

The API offers `forge.creator.submit` when `creator_studio`, the connector, and the separate API switch `FORGE_STUDIO_CONNECTOR_SUBMIT=1` are enabled. The owner first creates the job in Studio. A compatible client must register with the new scope, request it in the PKCE authorization, and show the fresh consent screen. Registration alone grants no access. To discover jobs and read their briefs, also request `forge.creator.read` at both steps. A submit-only client can receive the existing job ID from the owner.

1. Call `creator_get_submission_status` with the job ID. It returns the current submission ID, manifest digest, base revision, draft revision, inventory digest, and file names with byte lengths and digests. If the worker rejected an earlier attempt, `creator_begin_submission` with its rejected submission ID opens one corrected attempt using that source.
2. Call `creator_read_source_file` for an individual file using those draft coordinates and its exact digest. Start at byte zero and follow `nextOffsetBytes` until it is null. A page contains at most 32 KiB of complete UTF-8 characters. Refresh the status if the version changes.
3. Call `creator_submit_source_file` with the same coordinates, path, prior file digest, replacement text, and a fresh idempotency key. Send null for the prior digest when adding a file. To delete one existing file, send its observed digest and null text. All required paths must exist when sealing. Review the returned file digest, draft revision and inventory digest. The signed manifest may lower the 48 KiB per-file, 50-file and 512 KiB per-job ceilings.
4. Read current status and call `creator_finalize_submission` with its exact coordinates and a new idempotency key. Save the signed receipt. Its channel is `mcp` when the connector first sealed the attempt. The committed delivery enters Studio's existing private validation outbox. Studio and the connector return the same receipt and validation status.
5. For a lost response, repeat the identical request with its original key. An owner-initiated correction receives a new submission ID linked to the rejected attempt. Final placement remains a separate action in the host.

Every tool verifies the current job owner, property, and ownership epoch, including retries and subsequent source pages. An existing brief-only grant cannot read source files or change a draft. The connector permits 30 accepted edits per rolling minute and ten first-time seals per rolling 24 hours per account. Independent grants share this budget. Replaying a committed operation is free. Turning off the submit switch blocks access and refresh for grants containing submit. Task-only and brief-only grants continue to work.

## Staging configuration

The Studio flag is `creator_studio` in `FORGE_FLAGS_JSON` on both Web and API. It defaults off. The Next.js deployment needs the staging Forge sign-in configuration, the same assertion secret as its API, its own public origin, and the exact Multyverz origin in `FORGE_STUDIO_HOST_ORIGIN`. Configure `FORGE_API_URL` for the isolated persistent API.

| Private API setting | Purpose |
| --- | --- |
| `FORGE_STATE_DB_PATH` | Durable SQLite volume for links, encrypted jobs, receipt history and the validation outbox. Run the pilot API with one process. |
| `FORGE_STUDIO_HOST_ORIGIN`, `FORGE_STUDIO_HOST_TOKEN` | HTTPS host origin issuing the handoff and the server credential paired with Multyverz's `MVZ_FORGE_STUDIO_TOKEN`. |
| `FORGE_STUDIO_STORAGE_KEY`, `FORGE_STUDIO_SIGNING_KEY`, `FORGE_STUDIO_KEY_ID` | Separate 32-byte keys in padded Base64 for AES-GCM storage and Ed25519 signing, plus the enrolled signing-key ID. Back up the storage key with the durable state. |
| `FORGE_STUDIO_STARTER` | Absolute path to the operator-installed starter JSON. Include the host's canonical `propertyId`, the SDK, template, context, asset-rights, host-policy and validator-profile pins, acceptance criteria, editable roots/extensions, required paths and exact starter source. Install the same pins in the worker. |
| `FORGE_VALIDATOR_ORIGIN`, `FORGE_VALIDATOR_TOKEN` | The private worker's authenticated HTTPS ingress and its Studio validation credential. Enroll the job ID and tenant in the worker's scoped client policy. |
| `FORGE_VALIDATOR_PUBLIC_KEY`, `FORGE_VALIDATOR_ISSUER`, `FORGE_VALIDATOR_KEY_ID`, `FORGE_STUDIO_PLUGIN_ID` | Independently provisioned worker public key (32 bytes, padded Base64), signing identity and expected candidate plugin. |

The host issues a 90-second code from `POST /api/parcels/7247028/forge-handoff`. Studio calls the authenticated host endpoints `POST /api/forge/studio/redeem` and `POST /api/forge/studio/recheck`. Operations are `context`, `draft`, `submit` and `preview`. Multyverz supplies the worker's independent authority endpoint at `POST /api/forge/validator/authority`.

Studio accepts file edits at `PUT /api/studio/jobs/{jobId}/file`, seals the materialized inventory at `POST /api/studio/jobs/{jobId}/finalize`, and dispatches the committed delivery to `POST /v1/validate` on the worker. A validation outage leaves the submission queued for retry. An authenticated owner can revise a rejected attempt at `POST /api/studio/jobs/{jobId}/revise`. The next receipt links the rejected parent.

Once validation passes, `POST /api/studio/jobs/{jobId}/preview` sends the signed result to `POST /api/forge/studio/preview` on the host. Studio checks the job, submission, property, owner period, subject, artifact digest, link origin and expiry in the response. The host authenticates the browser again when it serves the playable candidate.
