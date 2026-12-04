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
