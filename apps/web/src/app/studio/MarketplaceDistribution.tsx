'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReviewCandidate } from './MarketplaceReview';
import { request, StudioError } from './request';

type Listing = {
  title: string; summary: string; version: string; license: string; price: 'free';
  audience: 'public'; additionalCost: 'none'; dataAccess: 'none'; assetUse: string; ownership: string;
};
type Scope = ReviewCandidate & {
  approvalReceiptId: string; revision: number; publicListing: Listing;
  publicListingDigest: string; releaseManifestDigest: string; audience: 'public';
  declaredBehavior: { behavior: string; capabilities: string[] }; publicMediaDigests: string[];
};
type Offer = {
  scope: Scope; scopeDigest: string;
  consentReceipt: null | {
    consent: { decision: string; scopeDigest: string; publicationAuthorized: false; decidedAt: string };
    consentDigest: string; signature: string;
  };
};

export function MarketplaceDistribution({ candidate, approvalReceiptId, revision }: {
  candidate: ReviewCandidate; approvalReceiptId: string; revision: number;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const retry = useRef<{ digest: string; id: string } | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function load(authorize: boolean) {
    if (pending.current || (authorize && !offer)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError('');
    try {
      let action: object = { action: 'distribution_status' };
      if (authorize && offer) {
        if (retry.current?.digest !== offer.scopeDigest)
          retry.current = { digest: offer.scopeDigest, id: crypto.randomUUID() };
        action = { action: 'authorize_free_distribution', expectedScopeDigest: offer.scopeDigest, requestId: retry.current.id };
      }
      const reply = await request<Offer>('jobs/' + candidate.jobId + '/marketplace-draft', 'POST', {
        ...action, draftId: candidate.draftId, submissionId: candidate.submissionId,
        artifactDigest: candidate.artifactDigest, approvalReceiptId, expectedRevision: revision,
      }, controller.signal);
      if (controller.signal.aborted) return;
      const scope = reply.scope, listing = scope.publicListing, receipt = reply.consentReceipt;
      if (scope.approvalReceiptId !== approvalReceiptId || scope.revision !== revision ||
          (['projectId','jobId','draftId','submissionId','artifactDigest','resultDigest'] as const).some(k => scope[k] !== candidate[k]) ||
          scope.audience !== 'public' || listing.audience !== scope.audience || listing.price !== 'free' ||
          listing.additionalCost !== 'none' || listing.dataAccess !== 'none' || scope.declaredBehavior.capabilities.length !== 0 || scope.publicMediaDigests.length !== 0 ||
          (authorize && (!receipt || reply.scopeDigest !== offer?.scopeDigest)) ||
          (receipt && (receipt.consent.scopeDigest !== reply.scopeDigest || receipt.consent.publicationAuthorized !== false ||
            receipt.consent.decision !== 'authorize_free_distribution')))
        throw new StudioError('distribution_terms_changed', 409);
      setOffer(reply);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setOffer(null);
      setError(reason instanceof StudioError && reason.code === 'distribution_terms_changed'
        ? 'The staged public terms or release evidence differ from this offer. Studio requires matching terms before you can authorize.'
        : reason instanceof StudioError && reason.status === 409
        ? 'The approval or terms changed. Reopen the current terms before authorizing.'
        : 'Studio could not confirm distribution consent. Reopen the terms to check the receipt.');
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const listing = offer?.scope.publicListing;
  return <section aria-label="Free Marketplace distribution">
    {!offer && <button type="button" disabled={busy} onClick={() => void load(false)}>Review free distribution terms</button>}
    {offer && listing && <>
      <h5>Free Marketplace distribution</h5>
      <p>A public Marketplace listing lets eligible Multyverz property owners install this version.</p>
      <dl>
        <dt>Listing</dt><dd>{listing.title} · {listing.version}</dd>
        <dt>Description</dt><dd>{listing.summary}</dd>
        <dt>License</dt><dd>{listing.license}</dd>
        <dt>Price and access</dt><dd>Free install. No additional cost, data access, or permissions.</dd>
        <dt>Listing media</dt><dd>None</dd>
        <dt>Public asset declaration</dt><dd>{listing.assetUse}</dd>
        <dt>Public ownership declaration</dt><dd>{listing.ownership}</dd>
        <dt>Declared game behavior</dt><dd>{offer.scope.declaredBehavior.behavior}</dd>
      </dl>
      <details><summary>Exact release and listing</summary>
        <p>Game artifact <code>{candidate.artifactDigest}</code></p>
        <p>Release manifest <code>{offer.scope.releaseManifestDigest}</code></p>
        <p>Public listing <code>{offer.scope.publicListingDigest}</code></p>
      </details>
      {offer.consentReceipt ? <>
        <p role="status">You authorized free distribution of this version. Marketplace release checks are still required.</p>
        <a download="studio-distribution-consent.json" href={'data:application/json;charset=utf-8,' +
          encodeURIComponent(JSON.stringify(offer.consentReceipt))}>Download signed consent receipt</a>
      </> : <button type="button" disabled={busy} onClick={() => void load(true)}>Authorize free distribution of this version</button>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
