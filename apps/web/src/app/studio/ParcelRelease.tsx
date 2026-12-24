'use client';

import { useEffect, useRef, useState } from 'react';
import { MarketplaceDraft } from './MarketplaceDraft';
import { MarketplaceReview, type ReviewCandidate } from './MarketplaceReview';
import { request, StudioError } from './request';

function releasePhases(noun: 'game' | 'greeting' | 'project', property: string) {
  return {
    unplayed: { label: 'Ready to try privately', action: `Try this ${noun} at ${property}` },
    played: { label: 'Tried privately · awaiting your approval', action: 'Review for ' + property },
    approved: { label: 'Approved · ready to go live', action: 'Review before going live at ' + property },
    active: { label: `This ${noun} is live`, action: `Manage the live ${noun} at ${property}` },
    superseded: { label: `This ${noun} was previously live`, action: 'See the live project at ' + property },
  };
}
type Release = { state: keyof ReturnType<typeof releasePhases>; receiptId: string | null; revision: number;
  submissionId: string; artifactDigest: string | null; parcelUrl: string; marketplaceDraftAvailable?: boolean };

export function ParcelRelease({ jobId, submissionId, artifact, onError, noun = 'greeting', propertyName = '84 Meadowbrook Dr', savedCandidate }: {
  propertyName?: string;
  noun?: 'game' | 'greeting' | 'project';
  jobId: string; submissionId: string; artifact: string; onError: (reason: unknown) => void;
  savedCandidate?: ReviewCandidate;
}) {
  const phases = releasePhases(noun, propertyName);
  const [release, setRelease] = useState<Release | null>(null);
  const [failure, setFailure] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [opening, setOpening] = useState(false);
  const pendingPreview = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);
  const base = 'jobs/' + jobId;

  useEffect(() => () => pendingPreview.current?.abort(), []);

  useEffect(() => {
    let sequence = 0;
    async function load() {
      const generation = ++sequence;
      try {
        const next = await request<Release>(base + '/release-state');
        if (generation !== sequence) return;
        if (next.submissionId !== submissionId || (next.artifactDigest !== artifact &&
          !(next.state === 'unplayed' && next.artifactDigest === null))) throw new StudioError('stale_submission', 409);
        setRelease(next); setFailure(false); setBlocked(false);
      } catch (reason) {
        if (generation !== sequence) return;
        setRelease(null);
        if (reason instanceof StudioError && reason.code === 'release_blocked') {
          setBlocked(true); setFailure(false); return;
        }
        setBlocked(false); setFailure(true);
        if (reason instanceof StudioError && [401, 403, 404, 409].includes(reason.status)) onError(reason);
      }
    }
    function resume() { if (document.visibilityState === 'visible') void load(); }
    void load();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      sequence++;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [base, submissionId, artifact, onError, retry]);

  async function openPreview() {
    if (pendingPreview.current) return;
    const pending = new AbortController();
    pendingPreview.current = pending;
    setOpening(true);
    try {
      const { previewUrl } = await request<{ previewUrl: string }>(base + '/preview', 'POST', { submissionId, artifactDigest: artifact }, pending.signal);
      if (!pending.signal.aborted) window.location.assign(previewUrl);
    } catch (reason) {
      if (!pending.signal.aborted) onError(reason);
    } finally {
      pendingPreview.current = null;
      if (!pending.signal.aborted) setOpening(false);
    }
  }
  return <section aria-labelledby="parcel-release"><h2 id="parcel-release">{propertyName}</h2>
    {!release && <p role="status">{blocked ? 'Playback is blocked for this version.' :
      failure ? `Multyverz could not confirm the status of this ${noun}.` : `Checking this ${noun} in Multyverz…`}</p>}
    {blocked && <button onClick={() => setRetry(n => n + 1)}>Check again</button>}
    {failure && <><button onClick={() => setRetry(n => n + 1)}>Check again</button>
      <button disabled={opening} onClick={() => void openPreview()}>Open private preview</button></>}
    {release && <><p role="status">{release.marketplaceDraftAvailable && release.state === 'played'
      ? 'Played privately' : phases[release.state].label}</p>
      {release.state === 'active' || release.state === 'superseded'
        ? <a href={release.parcelUrl} referrerPolicy="no-referrer">{phases[release.state].action}</a>
        : <button disabled={opening} onClick={() => void openPreview()}>{release.marketplaceDraftAvailable && release.state === 'played'
          ? 'Play this version again' : phases[release.state].action}</button>}
    </>}
    <details><summary>Build details</summary><p>Validated artifact <code>{artifact}</code></p>
      {release && <p>Property revision {release.revision}</p>}
      {release?.receiptId && <p>Multyverz receipt <code>{release.receiptId}</code></p>}
    </details>
    {release?.marketplaceDraftAvailable && release.state !== 'unplayed' && release.submissionId === submissionId &&
      release.artifactDigest === artifact ? <MarketplaceDraft key={jobId + submissionId + artifact}
        jobId={jobId} submissionId={submissionId} artifactDigest={artifact} savedCandidate={savedCandidate} /> :
        (blocked || failure || release) && savedCandidate && <MarketplaceReview candidate={savedCandidate} canSubmit={false} />}
  </section>;
}
