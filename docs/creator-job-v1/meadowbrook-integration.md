# Meadowbrook pilot integration

## Staging baseline

The Meadowbrook Studio web and API runtime at the December 3, 2026 staging handoff was `3ca8ae18e586434834bd31eb441869718650c7a0` on `codex/studio-handoff-recovery`. The owner confirmed the first private greeting played at 84 Meadowbrook Dr. Studio verified the existing artifact against the current owner binding at property revision `0`. The first live release still awaited the owner's choice in Multyverz.

When integrating later Studio changes, carry forward the authenticated release-state read and the update flow together. Studio refreshes the host's state when the owner returns from the parcel. **Create an update** calls `POST /api/studio/jobs/{jobId}/revise` with the current submission ID as `parentSubmissionId`. It opens a new submission in the same job and preserves the previous attempt and receipt. Multyverz continues serving the active greeting until the owner changes it there.

## Connect the parcel

On the Multyverz parcel page, **Create with Forge** opens `GET /studio/handoff`. Studio redirects to `/studio` and completes sign-in. The signed-in member selects **Connect 84 Meadowbrook Dr**. Studio opens the parcel in a new window. If Vercel sign-in interrupts that window, finish signing in there, return to Studio, and select the parcel again.

Multyverz verifies the owner and current ownership period. The two windows check each other's configured HTTPS origin, the initiating window and a fresh per-attempt nonce. Multyverz issues a one-time code after those checks and returns it directly to the Studio window. Studio sends the code in a same-origin JSON `POST /studio/handoff` and stores it in a short-lived HttpOnly cookie. The URL contains only the parcel and launch mode. When the member chooses **Connect this property**, the Forge server redeems the code and binds the verified host subject to that Forge account.

The Studio UI is `/studio`. Its same-origin BFF and private API use `/bff/studio` and `/api/studio`. The pilot is scoped to host lot `7247028`, Upland mainnet property `79520532643411`. The host's opaque property reference and owner epoch identify each private project. A fresh host check is required for every owner operation.

The sealed worker delivery contains exactly `signedManifest`, `signedReceipt`, `inventory`, and `files`. The last maps canonical paths to standard padded Base64 of the exact UTF-8 bytes. The private job status shows a playable link only after a verified validation result and a matching, authorized Multyverz preview response.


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
