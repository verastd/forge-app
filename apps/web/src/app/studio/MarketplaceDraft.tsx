'use client';

import { useEffect, useRef, useState } from 'react';
import { request, StudioError } from './request';
import { MarketplaceReview, type ReviewCandidate } from './MarketplaceReview';

type Listing = {
  title: string; summary: string; version: string; assetUse: string; ownership: string; license: string;
  audience: 'private_review'; price: 'free'; additionalCost: 'none'; dataAccess: 'none';
};
type Review = {
  state: 'prefill' | 'private_draft'; listing: Listing; draftId?: string; reviewEnabled?: boolean;
  projectId: string; jobId: string; submissionId: string; artifactDigest: string; resultDigest: string;
  acceptance: string[]; checks: Record<string, string>; capabilities: string[];
  assetRights: { sourcePin: { digest: string }; authorFields: {
    starterSource: { path: string; digest: string }[]; externalAssets: string[];
  } };
};
const FREE_PILOT_LICENSE = 'Multyverz free pilot, play only';

const fields = [
  ['title', 'Listing title', 80], ['summary', 'Description', 280], ['version', 'Listing version', 32],
  ['assetUse', 'Assets used and where they came from', 280],
  ['ownership', 'Who owns this game and its assets?', 280],
] as const;
const messages: Record<string, string> = {
  play_required: 'Play this version privately before preparing its listing.',
  stale_submission: 'This submission changed. Open the current game receipt.',
  marketplace_draft_conflict: 'A draft already exists or the request changed. Reopen the saved draft.',
  marketplace_listing_invalid: 'Check the listing fields and free pilot terms.',
  marketplace_draft_missing: 'There is no saved Marketplace draft for this version.',
  marketplace_candidate_unavailable: 'This version is unavailable for Marketplace review.',
  release_blocked: 'Multyverz has blocked playback and new review submissions for this version.',
  entitlement_revoked: 'Your current property access does not allow this action.',
};

export function MarketplaceDraft({ jobId, submissionId, artifactDigest, archived = false, savedCandidate }: {
  jobId: string; submissionId: string; artifactDigest: string; archived?: boolean; savedCandidate?: ReviewCandidate;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const retry = useRef<{ content: string; id: string } | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function open(save: boolean) {
    if (pending.current || (save && review?.state !== 'prefill')) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError('');
    try {
      let action: object = { action: archived ? 'lookup_saved' : 'prepare' };
      if (save && review) {
        const content = JSON.stringify(review.listing);
        if (retry.current?.content !== content) retry.current = { content, id: crypto.randomUUID() };
        action = { action: 'create', requestId: retry.current.id, listing: review.listing };
      }
      const result = await request<Review>('jobs/' + jobId + '/marketplace-draft', 'POST',
        { ...action, submissionId, artifactDigest }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.jobId !== jobId || result.submissionId !== submissionId || result.artifactDigest !== artifactDigest)
        throw new StudioError('stale_submission', 409);
      setReview(result.state === 'prefill'
        ? { ...result, listing: { ...result.listing, license: result.listing.license || FREE_PILOT_LICENSE } }
        : result);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof StudioError && ([401, 403, 404].includes(reason.status) ||
        ['stale_submission', 'play_required', 'marketplace_candidate_unavailable', 'release_blocked'].includes(reason.code))) setReview(null);
      setError((reason instanceof StudioError && messages[reason.code]) || 'The private Marketplace draft is unavailable. Try again.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const saved = review?.state === 'private_draft';
  const candidate = saved && review.reviewEnabled && review.draftId
    ? { ...review, draftId: review.draftId } : savedCandidate;
  return <section aria-label="Marketplace review draft">
    {!review && <button disabled={busy} onClick={() => void open(false)}>{archived ? 'Check for a saved Marketplace draft' : 'Prepare a private Marketplace draft'}</button>}
    {error && <p role="alert">{error} {review && <button disabled={busy} onClick={() => void open(false)}>Reopen draft</button>}</p>}
    {review && <><h3>{saved ? 'Saved private Marketplace draft' : 'Private Marketplace draft'}</h3>
      <p>This pilot accepts free installs with no additional costs or data access. Saving a draft keeps the listing private.</p>
      <p>Effective permissions: {review.capabilities.join(', ') || 'none'}</p>
      <details><summary>Previewed version and rights evidence</summary>
        <p>Project <code>{review.projectId}</code><br />Submission <code>{submissionId}</code><br />Artifact <code>{artifactDigest}</code></p>
        <p>Validation result <code>{review.resultDigest}</code></p>
        <ul>{review.acceptance.map(item => <li key={item}>{item}</li>)}</ul>
        <p>Passed checks: {Object.entries(review.checks).filter(([, value]) => value === 'passed').map(([name]) => name).join(', ')}</p>
        <p>Asset rights record <code>{review.assetRights.sourcePin.digest}</code></p>
        <ul>{review.assetRights.authorFields.starterSource.map(file => <li key={file.path}>{file.path} · <code>{file.digest}</code></li>)}</ul>
        <p>External assets: {review.assetRights.authorFields.externalAssets.join(', ') || 'none in the starter'}</p>
      </details>
      <form onSubmit={event => { event.preventDefault(); if (!saved) void open(true); }}>
        {fields.map(([name, label, max]) => <label key={name}>{label}
          <input required value={review.listing[name]} maxLength={max} readOnly={saved} disabled={busy}
            pattern={name === 'version' ? '(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)' : undefined}
            onChange={event => setReview({ ...review, listing: { ...review.listing, [name]: event.target.value } })} />
        </label>)}
        <label>Distribution license
          <input value={review.listing.license} readOnly />
        </label>
        {saved ? <p role="status">Private draft reference <code>{review.draftId}</code></p>
          : <button disabled={busy} type="submit">Save private review draft</button>}
      </form>
    </>}
    {candidate && <MarketplaceReview key={candidate.draftId} candidate={candidate} canSubmit={!archived} />}
  </section>;
}
