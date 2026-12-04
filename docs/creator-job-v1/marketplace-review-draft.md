# Private Marketplace review drafts

Studio implements the protected Multyverz v1 intake defined in `docs/FORGE_MARKETPLACE_REVIEW_DRAFT.md` in the Multyverz repository. Both applications use the **integer schema version 1, read/create contract**. Studio hosts the form. Multyverz stores the private review draft. This handoff has no browser redirect or automatic registry action.

## Creator flow

The current submission must belong to the signed-in publisher and have a passing signed game result. The protected host must confirm that the owner played that exact artifact and advertise `marketplaceDraftAvailable: true` on its existing release-state response. The Studio service also requires `FORGE_STUDIO_MARKETPLACE_DRAFTS=1`. The host flag is `MVZ_FORGE_MARKETPLACE_DRAFTS=1`. Keep both disabled until the protected integration is commissioned.

From the Studio project or receipt, **Prepare a private Marketplace draft** reads the candidate's existing draft. A verified missing-draft response opens the prefilled form. It shows the signed build identity, author-visible asset inventory and rights pin, tests, empty permissions and free pilot terms. Asset use, ownership and license require creator input. **Save private review draft** is an explicit private intake action. Reopening the same candidate retrieves its saved metadata and receipt.

## Wire contract

The authenticated Studio BFF accepts `POST /api/studio/jobs/{jobId}/marketplace-draft` with `submissionId`, `artifactDigest` and an `action` of `prepare` or `create`. Create also requires a UUID `requestId` and the listing. The API derives the publisher, project and binding and verifies the exact signed validator envelope. It calls the existing dedicated host callback origin with the Studio service bearer and Preview edge credential.

`POST /api/forge/studio/marketplace-draft` receives `schemaVersion: 1`, `action: read | create`, `subjectRef`, `propertyRef`, `expectedEpoch`, `publisherRef`, `projectId`, `jobId`, `submissionId`, `artifactDigest` and `resultDigest`. Create adds `requestId` and `listing`. The host retrieves its own signed preview evidence by these coordinates. No source, bundle, credential or preview URL crosses the draft handoff.

Listing fields are `title`, `summary`, proposed semantic `version`, `audience: private_review`, `assetUse`, `ownership`, `license`, `price: free`, `additionalCost: none` and `dataAccess: none`. The proposed listing version is editable. The source submission and artifact digests are immutable.

The host returns HTTP 201 on first create and HTTP 200 on read or identical retry, with `schemaVersion: 1`, `state: private_draft`, a UUID `draftId`, `createdAt`, exact project/job/submission and result/artifact digests, checks, capabilities and listing. Only HTTP 404 with JSON `error: draft_not_found` permits a blank form. Changed requests conflict. Missing previews, unplayed candidates, revoked identity, mismatched digests and unavailable hosts fail closed. Creator retries use the same UUID for the same listing. The host independently checks publisher, tenure, gameplay receipt, signed bytes and quarantine. Publication, approval and installation require their own workflows.
