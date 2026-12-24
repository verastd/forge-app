'use client';

/**
 * "Prepare the GitHub issue", in the admin panel while a passed proposal waits
 * to be published. Publish on a live build needs one open issue in
 * verastd/forge-app labelled `forge-proposal:<id>`, with size, tier floor and
 * bounty labels that match the saved draft. This writes that issue from the
 * saved draft and the house's scope (`lib/publish-issue`), and opens GitHub's
 * new-issue form filled with it, so the admin checks it there and submits.
 * FORGE itself creates nothing on GitHub.
 *
 * "Copy issue text" copies the body, with a visible answer: copied, or why
 * not, with the text selected to copy by hand.
 */

import { useEffect, useRef, useState } from 'react';
import type { DraftTask, HouseSpec } from '@forge/shared';

import { prepareIssue } from '../../../lib/publish-issue';
import styles from '../propose.module.css';

type CopyState = 'idle' | 'copying' | 'copied' | 'failed';

export function IssuePrep({ proposalId, draft, spec }: { proposalId: number; draft: DraftTask; spec: HouseSpec | undefined }) {
  const [origin, setOrigin] = useState<string | null>(null);
  const [copy, setCopy] = useState<CopyState>('idle');
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // A saved draft that changes makes the old "Copied" untrue.
  useEffect(() => {
    setCopy('idle');
  }, [draft, spec]);

  if (origin === null) {
    return (
      <p className="loading-line" aria-busy="true">
        <span className="spinner" aria-hidden="true" />
        Preparing the GitHub issue…
      </p>
    );
  }

  const prepared = prepareIssue(proposalId, draft, spec, `${origin}/propose/${proposalId}`);

  const copyBody = () => {
    if (copy === 'copying') return;
    setCopy('copying');
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clipboard === undefined) {
      setCopy('failed');
      bodyRef.current?.select();
      return;
    }
    clipboard.writeText(prepared.body).then(
      () => setCopy('copied'),
      () => {
        setCopy('failed');
        bodyRef.current?.select();
      },
    );
  };

  return (
    <div className={styles.houseGroup} role="group" aria-labelledby="issue-prep-heading">
      <h3 id="issue-prep-heading" className={styles.subTitle}>
        Prepare the GitHub issue
      </h3>
      <p className="muted">
        Publishing needs one open issue in verastd/forge-app labelled <code>forge-proposal:{proposalId}</code>, with labels
        that match the saved draft. This is written from the saved draft and the house&apos;s scope: open GitHub&apos;s form,
        check it, and submit it there. Then come back and publish. It is public once you submit it.
      </p>
      <p className="faint">Title: {prepared.title}</p>
      <p className="faint">Labels: {prepared.labels.join(', ')}</p>
      <p className="faint">
        GitHub&apos;s form applies only labels the repo already has. If <code>forge-proposal:{proposalId}</code> or the
        size label is missing there, create it under the repo&apos;s Labels first, or add it to the issue afterwards.
      </p>
      <label htmlFor="issue-prep-body" className="faint">
        Issue text
      </label>
      <textarea
        id="issue-prep-body"
        ref={bodyRef}
        className="text-input"
        readOnly
        rows={10}
        value={prepared.body}
      />
      <div className="row">
        <a className="btn btn-primary" href={prepared.url} target="_blank" rel="noopener noreferrer">
          Open GitHub&apos;s issue form
        </a>
        <button type="button" className="btn" onClick={copyBody} aria-disabled={copy === 'copying' || undefined} aria-busy={copy === 'copying' || undefined}>
          {copy === 'copying' && <span className="spinner" aria-hidden="true" />}
          {copy === 'copying' ? 'Copying…' : copy === 'copied' ? 'Copied' : 'Copy issue text'}
        </button>
      </div>
      {/* Announced politely, but not a second status region beside the panel's own outcome line. */}
      <p aria-live="polite" className="faint">
        {copy === 'copied' && 'The issue text is on your clipboard.'}
        {copy === 'failed' && "Couldn't copy here: the text above is selected, so copy it by hand."}
        {copy === 'idle' && !prepared.bodyInUrl && 'The text is too long for the link: paste it into the form from here.'}
      </p>
    </div>
  );
}
