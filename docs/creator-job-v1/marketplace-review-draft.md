# Private Marketplace review drafts

Studio implements the protected Multyverz v1 intake defined in `docs/FORGE_MARKETPLACE_REVIEW_DRAFT.md` in the Multyverz repository. Both applications use the **integer schema version 1, read/create contract**. Studio hosts the form. Multyverz stores the private review draft. This handoff has no browser redirect or automatic registry action.

## Creator flow

The current submission must belong to the signed-in publisher and have a passing signed game result. The protected host must confirm that the owner played that exact artifact and advertise `marketplaceDraftAvailable: true` on its existing release-state response. The Studio service also requires `FORGE_STUDIO_MARKETPLACE_DRAFTS=1`. The host flag is `MVZ_FORGE_MARKETPLACE_DRAFTS=1`. Keep both disabled until the protected integration is commissioned.

From the Studio project or receipt, **Prepare a private Marketplace draft** reads the candidate's existing draft. A verified missing-draft response opens the prefilled form. It shows the signed build identity, author-visible asset inventory and rights pin, tests, empty permissions and free pilot terms. Asset use, ownership and license require creator input. **Save private review draft** is an explicit private intake action. Reopening the same candidate retrieves its saved metadata and receipt.

## Wire contract

The authenticated browser route `POST /bff/studio/jobs/{jobId}/marketplace-draft` forwards to the Studio API at `POST /api/studio/jobs/{jobId}/marketplace-draft`. Both require `submissionId`, `artifactDigest` and an action. To save a draft, `create` also requires a UUID `requestId` and the listing. The API derives the publisher, project and binding and verifies the exact signed validator envelope. It calls the existing dedicated host callback origin with the Studio service bearer and Preview edge credential.

`POST /api/forge/studio/marketplace-draft` receives `schemaVersion: 1`, `action: read | create`, `subjectRef`, `propertyRef`, `expectedEpoch`, `publisherRef`, `projectId`, `jobId`, `submissionId`, `artifactDigest` and `resultDigest`. Create adds `requestId` and `listing`. The host retrieves its own signed preview evidence by these coordinates. No source, bundle, credential or preview URL crosses the draft handoff.

Listing fields are `title`, `summary`, proposed semantic `version`, `audience: private_review`, `assetUse`, `ownership`, `license`, `price: free`, `additionalCost: none` and `dataAccess: none`. The proposed listing version is editable. The source submission and artifact digests are immutable.

The host returns HTTP 201 on first create and HTTP 200 on read or identical retry, with `schemaVersion: 1`, `state: private_draft`, a UUID `draftId`, `createdAt`, exact project/job/submission and result/artifact digests, checks, capabilities and listing. Only HTTP 404 with JSON `error: draft_not_found` permits a blank form. Changed requests conflict. Missing previews, unplayed candidates, revoked identity, mismatched digests and unavailable hosts fail closed. Creator retries use the same UUID for the same listing. The host independently checks publisher, tenure, gameplay receipt, signed bytes and quarantine. Publication, approval and installation require their own workflows.

## Submit, track and withdraw a saved version

Studio supports the Multyverz contract in `docs/FORGE_MARKETPLACE_REVIEW_REQUEST.md`. In addition to the draft flags, the Studio API requires `FORGE_STUDIO_MARKETPLACE_REVIEWS=1`. The owner host and the dedicated callback require `MVZ_FORGE_MARKETPLACE_REVIEWS=1`. Existing clients continue to save and reopen drafts using the original contract. New clients show review actions after reading a valid status from the host.

Saving a listing leaves the reviewer queue empty. **Submit for private review** sends the saved listing for its exact signed game version to designated reviewers. **Refresh review status** reads the latest confirmed state and any reason the reviewer gave for requesting changes. **Withdraw from review** removes that version from the queue. The creator can explicitly resubmit a withdrawn version while it is still the current submission.

| Action on the existing route | Additional browser fields | Result |
| --- | --- | --- |
| `review_status` | `draftId` | Current host status, revision, next actor, receipt and reviewer feedback |
| `submit_review` | `draftId`, `requestId`, `expectedRevision` | Private review receipt for the selected current version |
| `withdraw_review` | `draftId`, `requestId`, `expectedRevision` | Withdrawal receipt for the selected current or archived version |
| `lookup_saved` | None | Studio sends a host `read` for the original receipt and returns an existing draft only |

All four operations use the original job, submission and artifact coordinates. Studio authenticates the member, checks their current parcel entitlement, verifies the validator signature and submitting author, and confirms exact-artifact playback. The callback receives the server-derived publisher, project, ownership epoch and result digest. A reviewed version can outlive a newer editing attempt. The original Studio receipt can still read or withdraw its saved request through the immutable archived submission. Starting a new review requires the current version.

The host reports `private_draft`, `submitted`, `in_review`, `changes_requested` or `withdrawn`. Revision zero has no transition receipt or timestamp. Each accepted transition has its own receipt UUID and UTC timestamp. A retry uses the original operation UUID and revision. The host can return its original acknowledgement after the reviewer has advanced the request. Studio then reads the current status before displaying it. A stale revision or disallowed transition requires a status refresh.

Studio keeps the host-confirmed draft ID with the encrypted submission so the publisher can reopen the original receipt after quarantine or after starting a new version. Status and withdrawal use the host’s receipt-specific authorization. The host still verifies the current owner, publisher, signed candidate and prior playback. Quarantine blocks playback, new submissions and reviewer access. Previously saved drafts also acquire their locator when Studio successfully reopens them or verifies a review response for their original draft ID.

An assigned reviewer’s private approval appears on the existing receipt as `approved_private`. The decision includes the signed manifest digest, frozen listing digest, prior claim receipt ID and literal `publicationAuthorized: false`. Studio checks the manifest against the signed validation result and the listing against the digest stored with the submission. For older drafts without a local listing digest, Studio records the digest from the authenticated host receipt. The publisher can withdraw a private approval on its original receipt, including during quarantine. Publication requires a separate authorization.

## Creator authorization for free distribution

The existing asset-use, ownership and license declarations accompany a listing for the `private_review` audience. A creator who wants eligible property owners to install the approved game opens **Review free distribution terms** on its current Studio receipt. Studio shows the public listing, including the asset-use and ownership text, license, free price, additional cost, data access, permissions, behavior and media. Only **Authorize free distribution of this version** signs the decision. The creator can reopen the receipt and download its signed JSON. Withdrawing the private approval invalidates the decision during release preflight.

### Studio request and receipt

Both actions use the signed-member `POST /bff/studio/jobs/{jobId}/marketplace-draft` and its existing Studio API route. Enable `FORGE_STUDIO_FREE_DISTRIBUTION=1` alongside the existing draft and review flags for isolated testing. The default is off. A current approved receipt advertises `distributionAvailable: true`. The signed-in publisher must own the job and have authored its signed game submission.

| Action | Required fields beyond `action` | Result |
| --- | --- | --- |
| `distribution_status` | `draftId`, `submissionId`, `artifactDigest`, `approvalReceiptId`, `expectedRevision` | Returns `scope`, `scopeDigest` and a nullable `consentReceipt`. Reading the offer does not sign it. |
| `authorize_free_distribution` | The same fields plus the displayed `expectedScopeDigest` and a UUID `requestId` | Confirms the current offer and returns its Ed25519-signed receipt. Retries of the same scope return the stored decision. |

Studio reads the frozen listing and the host's authenticated `publication_context` through its existing callback. It checks the approved revision, approval receipt, signed submission, validator result, Studio manifest and private listing digest. It fences storage against concurrent revision or authority changes. The consent is stored encrypted with the submission. New submissions start without a consent receipt.

### Multyverz release preflight contract

The private envelope contains `consent`, `consentDigest` and an unpadded base64url Ed25519 `signature` over the canonical UTF-8 consent object. Its type is `forge.creator.free-distribution-consent.v1`, its integer schema version is 1, and its decision is `authorize_free_distribution`. The signed decision includes the Studio issuer and key ID, creation time, request UUID, scope, and scope digest. The private reviewer receipt and this creator envelope each retain `publicationAuthorized: false`. A successful consent check supplies one input to the release decision.

| Signed scope | Independent source for the check |
| --- | --- |
| Publisher, subject, property, ownership epoch, project, job, submission, draft, approval receipt and revision | The authenticated Studio binding and a fresh Multyverz `publication_context` for that exact caller and receipt |
| Plugin ID, version, artifact, validator result, Studio manifest and frozen private listing digests | The current host context for the privately approved signed game |
| Release manifest digest | The SHA-256 of the actual `release.json` bytes, verified separately by Gauntlet. This pilot uses canonical JSON for the Signal Run single-file manifest, including its entry byte count, hash and empty capabilities. |
| Public audience, full public listing, declared behavior, public media digests and Sentinel policy | The exact public files and host-held Sentinel scope. `public-listing.json` is the frozen listing with `audience: "public"`. `public-behavior.json` contains `{"behavior":<listing summary>,"capabilities":[]}`. Both use sorted keys, UTF-8, compact separators and no trailing newline. This first offer covers an empty media set. |

The consumer can call `matches_free_distribution` with the creator envelope, trusted Studio key ID and Ed25519 public key, fresh context and binding, the operator-verified public scope, exact listing and release manifest bytes, and the current UTC time. Supply `expectedEpoch` from the authenticated request. Select keys from independent operator trust. Run the check when reading the release evidence and again against refreshed authority and scope at the release boundary. A missing receipt or mismatch blocks the creator-consent gate. Keep the existing Gauntlet, Sentinel, registry, revocation and installer checks. [Reference consumer](../../apps/api/src/forge_api/services/studio_distribution_proof.py)

### Release coordinator configuration

The coordinator uses `FORGE_STUDIO_RELEASE_DISPATCH_TOKEN` and an explicit `FORGE_STUDIO_RELEASE_DISPATCH_SCOPE` on the Studio API. Set the scope to a JSON object with `plugin`, `publisher`, and `property_ref` for the enrolled product, Forge member, and Multyverz property UUID. A missing or invalid scope disables claim, evidence and completion, even when the token is valid. All three operations enforce the same binding. Configure the scope before deploying this API version.

### Marketplace product assignment

Set `FORGE_STUDIO_MARKETPLACE_PRODUCT_IDS=1` on the staged API to offer **Browser game** using the installed browser game package. With the flag enabled, Studio persists a project ID, then requests its Marketplace ID through the existing protected Multyverz integration. If the host reserved the ID and Studio lost the response, retrying uses the same project ID. The existing greeting and Signal Run projects keep their prior identities. Set `FORGE_STUDIO_PRODUCT_CALLBACK_ORIGIN` only to target a verified dedicated Multyverz callback Preview for product reservation. Other Studio calls continue to use the standard staging callback.

The signed authoring manifest carries `marketplaceProductId`. The validator checks that reservation with the host, applies an enrolled build policy, and signs the same ID into the result and playable candidate. Studio requires the approved publication context to agree with the candidate and manifest. The consent receipt and queue item use that ID, and the canonical release manifest uses it as its product ID. Publishing an assigned product still requires the Marketplace review and registrar to accept the enrolled build profile and verify its exact product, publisher, project, and artifact.

On a host with Sentinel content intake, matching public material may be staged after the creator signs. Preflight requires the current staged scope. A different staged license, audience, behavior or media set invalidates the match. Studio returns HTTP 409 if the staged public material differs from the offer it can display. An editor for independently revised public copy is outside this first increment. [Route tests](../../apps/api/tests/test_studio_distribution.py)
