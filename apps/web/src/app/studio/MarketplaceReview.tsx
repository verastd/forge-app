'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { request, StudioError } from './request';
import { MarketplaceDistribution } from './MarketplaceDistribution';

export type ReviewCandidate = { draftId: string; projectId: string; jobId: string; submissionId: string; artifactDigest: string; resultDigest: string };
type Action = 'review_status' | 'submit_review' | 'withdraw_review';
const labels = {
  private_draft: 'Saved privately',
  submitted: 'Submitted for private review',
  in_review: 'In review',
  changes_requested: 'Changes requested',
  approved_private: 'Privately approved',
  withdrawn: 'Withdrawn from review',
};
type Status = ReviewCandidate & {
  status: keyof typeof labels; revision: number; receiptId: string | null; reason: string | null;
  nextActor: 'creator' | 'reviewer';
  distributionAvailable?: boolean;
  privateApproval?: { manifestDigest: string; listingDigest: string; claimReceiptId: string; publicationAuthorized: false };
};
const explanations = {
  private_draft: 'Submit this saved version when you are ready for a designated reviewer to see it.',
  submitted: 'A designated reviewer can now claim this version.',
  in_review: 'A reviewer is checking this version.',
  changes_requested: 'Use the reviewer’s feedback to prepare a revised build.',
  approved_private: 'The reviewer approved this exact build and listing. Publication requires separate authorization.',
  withdrawn: 'This version has left the private review queue.',
};

export function MarketplaceReview({ candidate, canSubmit }: { candidate: ReviewCandidate; canSubmit: boolean }) {
  const { draftId, projectId, jobId, submissionId, artifactDigest, resultDigest } = candidate;
  const [review, setReview] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const latestRevision = useRef(0);
  const retry = useRef<{ action: Action; revision: number; id: string } | null>(null);

  const run = useCallback(async (action: Action, revision?: number) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError('');
    const read = async (body: object) => {
      const receipt = await request<Status>('jobs/' + jobId + '/marketplace-draft', 'POST',
        { ...body, draftId, submissionId, artifactDigest }, controller.signal);
      if (receipt.draftId !== draftId || receipt.projectId !== projectId || receipt.jobId !== jobId ||
        receipt.submissionId !== submissionId || receipt.artifactDigest !== artifactDigest || receipt.resultDigest !== resultDigest)
        throw new StudioError('stale_submission', 409);
      if (!Object.hasOwn(labels, receipt.status) || (receipt.status === 'approved_private'
        ? receipt.privateApproval?.publicationAuthorized !== false : receipt.privateApproval !== undefined))
        throw new StudioError('marketplace_review_unavailable', 503);
      return receipt;
    };
    let confirmed = false;
    try {
      if (action !== 'review_status' && revision !== undefined) {
        if (retry.current?.action !== action || retry.current.revision !== revision)
          retry.current = { action, revision, id: crypto.randomUUID() };
        const ack = await read({ action, requestId: retry.current.id, expectedRevision: revision });
        confirmed = true;
        latestRevision.current = Math.max(latestRevision.current, ack.revision);
        retry.current = null;
      }
      // Replayed writes acknowledge the original operation. Read the latest host revision for display.
      const receipt = await read({ action: 'review_status' });
      if (controller.signal.aborted) return;
      if (receipt.revision < latestRevision.current) throw new StudioError('marketplace_review_changed', 409);
      latestRevision.current = receipt.revision;
      setReview(receipt);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (confirmed || action === 'review_status' || (reason instanceof StudioError && [401,403,404,409].includes(reason.status)))
        setReview(null);
      if (reason instanceof StudioError && reason.code === 'marketplace_review_unavailable') {
        setError('Private review is unavailable for this draft.');
      } else if (reason instanceof StudioError && reason.code === 'release_blocked') {
        setError('Multyverz has blocked submission for this version. You can still refresh its review status.');
      } else if (reason instanceof StudioError && reason.status === 409) {
        setError('The review or game version changed. Refresh its status before taking another action.');
      } else {
        setError(confirmed ? 'The host recorded your action. Refresh to see the current review status.'
          : 'Studio could not confirm the review status. You can refresh or retry.');
      }
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }, [draftId, projectId, jobId, submissionId, artifactDigest, resultDigest]);

  useEffect(() => {
    void run('review_status');
    return () => { active.current?.abort(); active.current = null; };
  }, [run]);

  const maySubmit = review?.status === 'private_draft' || review?.status === 'withdrawn';
  return <section aria-label="Private review">
    <h4>Private review</h4>
    {review && <><p role="status">{labels[review.status]}</p>
      {(!maySubmit || canSubmit) && <p>{explanations[review.status]}</p>}
      {review.reason && <div><h5>Reviewer feedback</h5><p>{review.reason}</p></div>}
      {review.receiptId && <p>Review receipt <code>{review.receiptId}</code> · Revision {review.revision}</p>}
      {review.privateApproval && <details><summary>Private approval evidence</summary>
        <p>Manifest digest <code>{review.privateApproval.manifestDigest}</code></p>
        <p>Listing digest <code>{review.privateApproval.listingDigest}</code></p>
        <p>Review claim receipt <code>{review.privateApproval.claimReceiptId}</code></p>
      </details>}
      {canSubmit && review.status === 'approved_private' && review.distributionAvailable === true && review.receiptId &&
        <MarketplaceDistribution key={review.receiptId + ':' + review.revision} candidate={candidate}
          approvalReceiptId={review.receiptId} revision={review.revision} />}
      {maySubmit ? canSubmit && <button type="button" disabled={busy} onClick={() => void run('submit_review', review.revision)}>
        Submit for private review</button> :
        <button type="button" disabled={busy} onClick={() => void run('withdraw_review', review.revision)}>Withdraw from review</button>}
    </>}
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={() => void run('review_status')}>Refresh review status</button>
  </section>;
}
