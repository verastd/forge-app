'use client';

/**
 * /propose/new: bring a proposal (Phase 5 contract §4). A title and a pitch
 * in plain English, each with a character count; sending it opens the new
 * proposal's page.
 *
 * Signed out, the visitor can write the proposal first: what they type is kept
 * on this device (`lib/proposal-draft`) through the sign-in, a reload or a
 * sign-in they cancel, and the form comes back filled. The practice
 * account gets the form, to try it, and is refused when it sends (a proposal
 * needs a GitHub member behind it), as the BFF refuses it on the build we
 * deploy. A member who already has a proposal on the floor is pointed at it
 * instead: the API refuses a second one (`one_active_proposal`) either way.
 *
 * The pitch's limit is the writer's (`pitchLimit`): an admin's is longer, and
 * only the API says who is one (`ProposalMe.isAdmin`, read with the rest of
 * `me`). Until it has said, and for the practice account, it is a member's.
 * When `me` can't be read the form still shows, counting to a member's
 * limit, and says so under the pitch with "Try again", which reads `me` once
 * more and keeps whatever has been typed.
 */

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { pitchLimit } from '@forge/shared';
import type { ProposalMe } from '@forge/shared';

import { useSession } from '../../../components/SessionProvider';
import { useToast } from '../../../components/Toast';
import { isDemoMode } from '../../../lib/mode';
import { aboutTitle, browserStorage, clearDraft, readDraft, writeDraft } from '../../../lib/proposal-draft';
import { createProposal, failureOf, loadMe, mayHaveHappened } from '../../../lib/proposals';
import { checkProposal, describeProposalError, pitchUncheckedNote, signInHref } from '../../../lib/proposals-format';
import { ProposalFields } from '../fields';
import { Loading, SwitchedOff, useProposalsFlag } from '../gate';
import styles from '../propose.module.css';

type FieldErrors = Partial<Record<'title' | 'pitch', string>>;

interface Problem {
  message: string;
  /** Where to go instead: your proposal already on the floor. */
  proposalId?: number;
}

export function NewProposalForm() {
  const flag = useProposalsFlag();
  const { session } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const practiceUser = session !== null && (isDemoMode() || session.demo);
  const identified = session !== null && !practiceUser;

  const [me, setMe] = useState<ProposalMe | null>(null);
  const [meSettled, setMeSettled] = useState(false);
  /** How many reads of `me` have failed in a row: then nobody knows yet whether the writer is an admin. */
  const [meFailures, setMeFailures] = useState(0);
  const [meChecking, setMeChecking] = useState(false);
  const pitchMax = pitchLimit(identified && me?.isAdmin === true);
  const [title, setTitle] = useState('');
  const [pitch, setPitch] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  /**
   * The form can be drawn on the server, and a click before the page has
   * come alive would submit it the browser's way, losing what was typed. So
   * the button waits for the page (it needs JavaScript to send anyway).
   */
  const [alive, setAlive] = useState(false);
  /** The kept draft (or the `?about=` subject) has been put back: from then on, what is typed is kept. */
  const [restored, setRestored] = useState(false);
  /** Signed out and on the way to /signin, with the draft kept. */
  const [leaving, setLeaving] = useState(false);
  /** A refusal takes focus once it is on screen, so it is heard and the form is next. */
  const focusProblem = useRef(false);

  useEffect(() => {
    setAlive(true);
  }, []);

  // Put back what was typed before a sign-in or a reload; otherwise start a
  // suggestion's title from what it is about. Once, on the first render in the browser.
  const about = searchParams.get('about');
  useEffect(() => {
    if (restored) return;
    const kept = readDraft(browserStorage());
    if (kept !== null) {
      setTitle(kept.title);
      setPitch(kept.pitch);
    } else {
      const fromAbout = aboutTitle(about);
      if (fromAbout !== null) setTitle(fromAbout);
    }
    setRestored(true);
  }, [about, restored]);

  // Keep what is typed on this device, so a sign-in or a reload loses nothing.
  useEffect(() => {
    if (!restored) return;
    writeDraft(browserStorage(), { title, pitch });
  }, [pitch, restored, title]);

  useEffect(() => {
    if (problem === null || !focusProblem.current) return;
    focusProblem.current = false;
    document.getElementById('new-proposal-problem')?.focus();
  }, [problem]);

  useEffect(() => {
    if (!flag.on || !identified) {
      return;
    }
    let cancelled = false;
    void loadMe()
      .then((result) => {
        if (!cancelled) setMe(result);
      })
      .catch(() => {
        // The form still shows: the API checks one-at-a-time itself. It counts
        // the pitch to a member's limit, and says why under the pitch.
        if (!cancelled) setMeFailures(1);
      })
      .finally(() => {
        if (!cancelled) setMeSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [flag.on, identified]);

  /**
   * "Try again" after `me` failed. What is typed stays: a proposal already on
   * the floor is pointed at rather than swapped in for the form (the API
   * refuses a second one either way), and the pitch field takes focus once
   * the line under it goes.
   */
  const checkAgain = useCallback(() => {
    if (meChecking) return;
    setMeChecking(true);
    void loadMe()
      .then(({ activeProposalId, ...rest }) => {
        setMe(rest);
        setMeFailures(0);
        if (activeProposalId === undefined) {
          document.getElementById('proposal-pitch')?.focus();
          return;
        }
        focusProblem.current = true;
        setProblem({ message: describeProposalError('one_active_proposal', 'create'), proposalId: activeProposalId });
      })
      .catch(() => {
        setMeFailures((failures) => failures + 1);
      })
      .finally(() => {
        setMeChecking(false);
      });
  }, [meChecking]);

  const submit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (sending) return;
      setProblem(null);
      const checked = checkProposal({ title, pitch }, pitchMax);
      if (!checked.ok) {
        setErrors(checked.errors);
        document.getElementById(checked.errors.title === undefined ? 'proposal-pitch' : 'proposal-title')?.focus();
        return;
      }
      setErrors({});
      setSending(true);
      void createProposal(checked.value)
        .then((id) => {
          clearDraft(browserStorage());
          toast.push('Your proposal is on the floor. It needs another member to second it.', 'ok');
          router.push(`/propose/${id}`);
        })
        .catch(async (error: unknown) => {
          const failure = failureOf(error);
          if (mayHaveHappened(error)) {
            // No answer is not a "no": if it landed, it is your proposal on the floor now.
            const landed = await loadMe().catch(() => null);
            focusProblem.current = true;
            setProblem({
              message: describeProposalError('upstream_timeout', 'create'),
              ...(landed?.activeProposalId === undefined ? {} : { proposalId: landed.activeProposalId }),
            });
            setSending(false);
            return;
          }
          if (failure.code === 'invalid_request' && failure.fields !== undefined) {
            const named: FieldErrors = {};
            for (const field of failure.fields) {
              if (/(^|\.)title$/.test(field)) named.title = describeProposalError({ code: 'invalid_request', fields: ['title'] }, 'create');
              if (/(^|\.)pitch$/.test(field)) named.pitch = describeProposalError({ code: 'invalid_request', fields: ['pitch'] }, 'create', pitchMax);
            }
            setErrors(named);
          }
          focusProblem.current = true;
          setProblem({
            message: describeProposalError(failure, 'create', pitchMax),
            ...(failure.proposalId === undefined ? {} : { proposalId: failure.proposalId }),
          });
          setSending(false);
        });
    },
    [pitch, pitchMax, router, sending, title, toast],
  );

  const heading = (
    <div>
      <Link href="/propose" className="faint">
        ← The floor
      </Link>
      <h1 className="page-title" style={{ marginTop: 10 }}>
        Bring a proposal
      </h1>
      <p className="lede">
        Say what FORGE should build and why it matters, in plain English. Another member has to second it
        before the floor debates it.
      </p>
    </div>
  );

  /**
   * Signed out: check what was written, keep it, and go to sign in. It comes
   * back here afterwards and the form is filled again from the kept draft.
   */
  const signInToSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (leaving) return;
    const checked = checkProposal({ title, pitch }, pitchMax);
    if (!checked.ok) {
      setErrors(checked.errors);
      document.getElementById(checked.errors.title === undefined ? 'proposal-pitch' : 'proposal-title')?.focus();
      return;
    }
    setErrors({});
    writeDraft(browserStorage(), { title, pitch });
    setLeaving(true);
    window.location.assign(signInHref('/propose/new'));
  };

  if (session === null) {
    if (flag.loading) {
      return (
        <main className="page stack-lg">
          {heading}
          <Loading text="Getting the form ready…" />
        </main>
      );
    }
    if (!flag.on) {
      return (
        <main className="page stack-lg">
          {heading}
          <SwitchedOff />
        </main>
      );
    }
    return (
      <main className="page stack-lg">
        {heading}
        <form className={`card ${styles.form}`} onSubmit={signInToSubmit} noValidate aria-describedby="proposal-keep">
          <ProposalFields
            idPrefix="proposal"
            title={title}
            pitch={pitch}
            onTitle={setTitle}
            onPitch={setPitch}
            errors={errors}
            pitchMax={pitchMax}
            readOnly={leaving}
          />
          <p id="proposal-keep" className="faint">
            Write it now and sign in to put it on the floor. What you write stays on this device until then, even
            if you close the page. Everything on the floor is public, your name included.
          </p>
          <div className="row">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!alive}
              aria-disabled={leaving || undefined}
              aria-busy={leaving || undefined}
            >
              {leaving && <span className="spinner" aria-hidden="true" />}
              {leaving ? 'Taking you to sign in…' : 'Sign in to put it on the floor'}
            </button>
            <Link href="/propose" className="btn btn-ghost">
              Cancel
            </Link>
          </div>
        </form>
      </main>
    );
  }

  if (flag.loading || (flag.on && identified && !meSettled)) {
    return (
      <main className="page stack-lg">
        {heading}
        <Loading text="Getting the form ready…" />
      </main>
    );
  }

  if (!flag.on) {
    return (
      <main className="page stack-lg">
        {heading}
        <SwitchedOff />
      </main>
    );
  }

  if (me?.activeProposalId !== undefined) {
    return (
      <main className="page stack-lg">
        {heading}
        <div className={`card stack ${styles.onFloor}`}>
          <p>
            <strong>You have a proposal on the floor.</strong> One at a time: once it&apos;s decided, you can
            bring another.
          </p>
          <p>
            <Link href={`/propose/${me.activeProposalId}`} className="btn">
              See your proposal
            </Link>
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="page stack-lg">
      {heading}
      {practiceUser && (
        <p className="demo-banner">
          Practice: try the form, but only a GitHub member can put a proposal on the floor. Nothing is saved.
        </p>
      )}
      <form className={`card ${styles.form}`} onSubmit={submit} noValidate aria-describedby="proposal-rules">
        <ProposalFields
          idPrefix="proposal"
          title={title}
          pitch={pitch}
          onTitle={setTitle}
          onPitch={setPitch}
          errors={errors}
          pitchMax={pitchMax}
          readOnly={sending}
        />
        {meFailures > 0 && (
          <div className="row">
            <p id="proposal-unchecked" role="status" className="faint">
              {pitchUncheckedNote(meFailures > 1)}
            </p>
            <button
              type="button"
              className="btn"
              onClick={checkAgain}
              aria-disabled={meChecking || undefined}
              aria-busy={meChecking || undefined}
            >
              {meChecking && <span className="spinner" aria-hidden="true" />}
              {meChecking ? 'Checking…' : 'Try again'}
            </button>
          </div>
        )}
        <p id="proposal-rules" className="faint">
          You can edit it until someone seconds it, and withdraw it until it&apos;s decided. Everything on the
          floor is public, your name included.
        </p>
        {problem !== null && (
          <div id="new-proposal-problem" tabIndex={-1} className={styles.problem} role="alert">
            <p>{problem.message}</p>
            {problem.proposalId !== undefined && (
              <Link href={`/propose/${problem.proposalId}`} className={styles.inlineLink}>
                See your proposal
              </Link>
            )}
          </div>
        )}
        <div className="row">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!alive}
            aria-disabled={sending || undefined}
            aria-busy={sending || undefined}
          >
            {sending && <span className="spinner" aria-hidden="true" />}
            {sending ? 'Putting it on the floor…' : 'Put it on the floor'}
          </button>
          <Link href="/propose" className="btn btn-ghost">
            Cancel
          </Link>
        </div>
      </form>
    </main>
  );
}
