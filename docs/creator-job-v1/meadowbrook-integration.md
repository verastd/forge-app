# Meadowbrook pilot integration

## Staging baseline

The Meadowbrook Studio web and API runtime at the December 3, 2026 staging handoff was `3ca8ae18e586434834bd31eb441869718650c7a0` on `codex/studio-handoff-recovery`. The owner confirmed the first private greeting played at 84 Meadowbrook Dr. Studio verified the existing artifact against the current owner binding at property revision `0`. The first live release still awaited the owner's choice in Multyverz.

When integrating later Studio changes, carry forward the authenticated release-state read and the update flow together. Studio refreshes the host's state when the owner returns from the parcel. **Create an update** calls `POST /api/studio/jobs/{jobId}/revise` with the current submission ID as `parentSubmissionId`. It opens a new submission in the same job and preserves the previous attempt and receipt. Multyverz continues serving the active greeting until the owner changes it there.

## Connect the parcel

On the Multyverz parcel page, **Create with Forge** opens `GET /studio/handoff`. Studio redirects to `/studio` and completes sign-in. The signed-in member selects **Connect 84 Meadowbrook Dr**. Studio opens the parcel in a new window. If Vercel sign-in interrupts that window, finish signing in there, return to Studio, and select the parcel again.

Multyverz verifies the owner and current ownership period. The two windows check each other's configured HTTPS origin, the initiating window and a fresh per-attempt nonce. Multyverz issues a one-time code after those checks and returns it directly to the Studio window. Studio sends the code in a same-origin JSON `POST /studio/handoff` and stores it in a short-lived HttpOnly cookie. The URL contains only the parcel and launch mode. When the member chooses **Connect this property**, the Forge server redeems the code and binds the verified host subject to that Forge account.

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

For the private staging API, run one `uvicorn forge_api.studio_staging:app` process on its allocated loopback port with `--no-access-log`. This entrypoint registers only the authenticated Studio routes and runs the validation outbox. It requires an explicit absolute `FORGE_STATE_DB_PATH` on the staging volume. The web tier handles owner sign-in and forwards its signed identity assertion. The contribution connector and its OAuth routes run in their own deployment.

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

## Make a greeting live at 84 Meadowbrook Dr

Open the existing project in Studio and choose **Try this greeting at 84 Meadowbrook Dr**. The Multyverz preview records that the verified build loaded. The property owner can then choose **Approve this greeting**, followed by **Make live at 84 Meadowbrook Dr**. Admitted staging visitors opening the address directly or from the map see the active greeting.

**Create an update** starts a new editable submission from the current source. The live greeting stays available while the owner edits and previews the update. After a second build goes live, open the address, choose **Review previous greeting** and then **Restore previous greeting** to return visitors to the earlier build. The first release also offers removal when the address has no previous greeting.

Studio reads the current submission's state through `GET /api/studio/jobs/{jobId}/release-state`. Its server uses the dedicated callback at `POST /api/forge/studio/release-state` and verifies the artifact, ownership period, job and submission in the reply. Only the signed-in property owner can approve, activate or restore a greeting through the owner host. The operator enables the release routes with `MVZ_FORGE_STAGING_RELEASES=1` on both isolated Multyverz deployments.


### Native Claude access to a selected Studio job

The owner chooses **Connect to Claude** in Studio. Claude opens its connector form with the project URL filled in. If the connector is already installed and its grant was revoked, **Reconnect in Claude** opens the connector list for fresh consent. Both paths work after validation. The protected Studio consent screen names the signed-in account, property, job and effective permissions. A grant applies to that job across its updates.

When the owner returns to Studio, it checks the current grant. **Open in Claude** starts a web chat with the selected job and attempt already in the opening message. The owner sends the message and describes the change in their own words. For a sealed submission the message requests its status and validation results. The connector retrieves the signed brief and permitted source through authenticated tools.

The job URL serves MCP discovery, PKCE registration, consent, refresh and revocation using Studio’s durable store. Each tool checks the member’s current title and ownership period. When the owner asks for a change to a validated version in Claude, `creator_start_private_update` opens a private child from that exact submission. Repeating the request returns the existing child. The same owner can also start the update in Studio. A rejected submission uses `creator_begin_submission` for a correction.

`creator_get_project_reference` reads the property context, template, validation profile, SDK package metadata, asset rights or host policy for this job. The Studio API loads the starter’s canonical `resources.json` from the read-only file named by `FORGE_STUDIO_CREATOR_REFERENCES`, checks the selected document against the manifest pin and returns the author-facing fields.

After finalizing, request `creator_get_submission_status` for the same job and submission. Its `statusUrl` opens the authenticated receipt and diagnostics. For the current validated submission, the host reports its placement state and property revision. An unplayed version is ready to preview. An active version is visible to visitors. If the host status is unavailable, the receipt still reports the independent validation result. The owner opens the private preview from the receipt and controls publication in Multyverz. Archived attempts retain their receipts.
