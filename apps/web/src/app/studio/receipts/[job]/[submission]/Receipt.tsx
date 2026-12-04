'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { request } from '../../../request';
import { ParcelRelease } from '../../../ParcelRelease';
import { MarketplaceDraft } from '../../../MarketplaceDraft';
import type { ReviewCandidate } from '../../../MarketplaceReview';

type Status = { jobId: string; submissionId: string; state: string; current: boolean; lookupMarketplaceDraft?: boolean;
  marketplaceReview?: ReviewCandidate;
  signedReceipt?: { receipt: { receiptId: string; submittedBy: string }; receiptDigest: string };
  validation?: { artifactDigest?: string; diagnostics?: { message: string }[] } };

export function Receipt({ job, submission }: { job: string; submission: string }) {
  const [result, setResult] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null); setFailed(false);
    void request<Status>(`jobs/${job}?submissionId=${submission}`, 'GET', undefined, controller.signal)
      .then(status => {
        if (status.submissionId !== submission || status.jobId !== job) throw new Error();
        if (!controller.signal.aborted) setResult(status);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [job, submission, refresh]);
  return <main className="page"><h1>Private submission receipt</h1>
    {failed ? <p role="alert">This submission is unavailable for your signed-in account.</p> : <p role="status">{result?.state.replaceAll('_', ' ') ?? 'Checking submission…'}</p>}
    {result?.signedReceipt && <p>Receipt <code>{result.signedReceipt.receipt.receiptId}</code><br />Digest <code>{result.signedReceipt.receiptDigest}</code></p>}
    {result?.signedReceipt?.receipt.submittedBy === 'studio-staging-operator' &&
      <p>The staging operator submitted this starter for private preview.</p>}
    {result?.validation?.diagnostics?.map((d, i) => <p key={i}>{d.message}</p>)}
    {result?.current && result.state === 'preview_requested' && result.validation?.artifactDigest && <ParcelRelease
      noun="project" jobId={job} submissionId={submission} artifact={result.validation.artifactDigest}
      savedCandidate={result.marketplaceReview} onError={() => { setResult(null); setFailed(true); }} />}
    {result && !result.current && result.lookupMarketplaceDraft && result.validation?.artifactDigest &&
      <MarketplaceDraft key={job + submission} jobId={job} submissionId={submission} artifactDigest={result.validation.artifactDigest}
        archived savedCandidate={result.marketplaceReview} />}
    <button onClick={() => setRefresh(n => n + 1)}>Refresh status</button> <Link href={'/studio#project=' + encodeURIComponent(job)}>Open Studio</Link>
  </main>;
}
