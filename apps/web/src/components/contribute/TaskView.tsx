'use client';

/**
 * One task, end to end (PRD I.2, Phase 4; Phase 7's three steps): read it,
 * claim it, get your copy, get your agent on it, send it for review, watch
 * it, iterate, release.
 *
 * This is Maya's screen, and Maya may never have used git. She signs in,
 * taps Claim, then three plain steps: 1. "Your copy" (Get started: FORGE
 * makes her own copy of FORGE's code on GitHub, with her one-time approval),
 * 2. "Your agent" (FORGE starts her agent, "Start it for me", or her agent
 * opens with the task typed in, "Open my agent"), 3. "Send for review"
 * (once the agent has pushed its work, FORGE opens the pull request in her
 * name). She never needs to know what a fork is. There is nothing to copy:
 * the brief only appears in a closed "Using another agent?" fallback.
 * Afterwards the same screen shows where it is, from the API's status,
 * polled every 15 seconds while the tab is visible.
 *
 * The links and the fallback carry the API's own brief (`TaskDetail.brief`,
 * personalized for the signed-in contributor), so every rail hands over the
 * same text; only the practice app, with nothing behind it, compiles one.
 *
 * Signed out, everything can be browsed and the claim button is "Sign in to
 * claim". The practice app (demo builds) simulates every step locally
 * (`lib/offline.ts`) and says so; its links still open real agents.
 */

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BridgeStage, BridgeStatus, CheckResults, RailList, RepoCopy, TaskDetail } from '@forge/shared';

import { Chip } from '../Chip';
import { LeaseCountdown } from '../LeaseCountdown';
import { RunEstimate } from '../RunEstimate';
import { useSession } from '../SessionProvider';
import { useToast } from '../Toast';
import { AgentHandoff, CallbackOutcome } from './AgentHandoff';
import { useContributeFlags } from './ContributeFlags';
import { CopyStep, RepoOutcomeNote, ReviewStep } from './RepoSteps';
import { TaskProgress } from './TaskProgress';
import {
  ConflictError,
  claimTask,
  errorCode,
  failureOf,
  fetchChecks,
  fetchRails,
  fetchStatus,
  fetchTaskDetail,
  mayHaveHappened,
  releaseTask,
} from '../../lib/api';
import { DEMO_IDENTITY, LEASE_HOURS_BY_SIZE } from '../../lib/fixtures';
import { rewardLabel, selectionLabel, tierFloorLabel } from '../../lib/format';
import {
  describeClaimError,
  describeTaskError,
  reviewSentBy,
  reviewState,
  startedSince,
  upstreamPullRequest,
} from '../../lib/handoff';
import type { RepoOutcome, StartOutcome } from '../../lib/handoff';
import { isDemoMode } from '../../lib/mode';

/** How often the status is read while the tab is visible. */
const POLL_MS = 15_000;
/** Failures back off, doubling, up to this. */
const MAX_BACKOFF_MS = 5 * 60_000;
/** After an "Open my agent" click, give the fire-and-forget note a moment before reading the status. */
const AFTER_OPEN_MS = 1500;
/**
 * A `?started=copilot` (which any link can carry) is said only when the
 * status shows FORGE started Copilot on this task this recently.
 */
const STARTED_WINDOW_MS = 10 * 60_000;
/**
 * Coming back to the tab reads the task again (its copy, and whether the agent
 * has pushed anything to send for review) at most this often: the API caches
 * that answer for a minute anyway.
 */
const DETAIL_RECHECK_MS = 60_000;
/** The query parameters the repo callback sends back (`/auth/github/repo/callback`). */
const REPO_OUTCOME_PARAMS = ['copy', 'synced', 'latest', 'review', 'pr', 'repo_error', 'status', 'files'] as const;
/** Claim refusals that are FORGE's rules working, not something going wrong. */
const RULES: ReadonlySet<string> = new Set(['tier_too_low', 'claim_rate_limit']);

/** Stages at which a pull request exists, so its checks are worth reading. */
const CHECKED_STAGES: ReadonlySet<BridgeStage> = new Set(['in_checks', 'in_review', 'shipping', 'shipped']);

interface Lease {
  leaseId?: number;
  leaseEndsAt: string;
  leaseHours: number;
  /** The claim only happened on this screen (the practice app). */
  practice: boolean;
}

export function TaskView({
  taskId,
  appSlug,
  outcome,
  repoSetup,
  repoOutcome,
}: {
  /** NaN when the URL's id is not a task number. */
  taskId: number;
  /** GITHUB_APP_SLUG, for the Copilot rail's install link; null when unset. */
  appSlug: string | null;
  /** What the Copilot callback sent back in the query string, once. */
  outcome: StartOutcome | null;
  /** FORGE's OAuth App is set up here, so "Get started" and "Send for review" can work (`repoApp()`). */
  repoSetup: boolean;
  /** What the repo callback sent back in the query string, once. */
  repoOutcome: RepoOutcome | null;
}) {
  const { session } = useSession();
  const flags = useContributeFlags();
  const toast = useToast();
  const demo = isDemoMode();
  const practice = demo || session?.demo === true;
  const signedIn = session !== null;
  /** The BFF vouches for this visitor, so reads come back personalized. */
  const identified = signedIn && !practice;
  /** The login the links name; the practice account has no fork. */
  const login = session !== null && !session.demo ? session.login : null;
  const validTask = Number.isSafeInteger(taskId) && taskId > 0;

  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(validTask);
  const [failed, setFailed] = useState(false);
  const [archive, setArchive] = useState<BridgeStatus | null>(null);
  const [failureCode, setFailureCode] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [lease, setLease] = useState<Lease | null>(null);
  const [takenBy, setTakenBy] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const pendingClaim = useRef<{ taskId: number; id: string } | null>(null);
  const [rails, setRails] = useState<RailList | null>(null);
  const [railsFailed, setRailsFailed] = useState(false);
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [checks, setChecks] = useState<CheckResults | null>(null);
  const [refresh, setRefresh] = useState(0);
  /** The status said the task isn't yours any more (released elsewhere, or its time ran out). */
  const [lost, setLost] = useState(false);
  /** A claim just landed: keyboard focus goes to the steps it opened. */
  const focusHandoff = useRef(false);
  /** Bumped to read the task again quietly, without the loading screen (`detailCheck` below). */
  const [detailCheck, setDetailCheck] = useState(0);
  const [checking, setChecking] = useState(false);
  /** The last stage the status reported: a new one is worth reading the task again for. */
  const lastStage = useRef<BridgeStage | null>(null);

  const holding = lease !== null;
  const governed = detail?.viewerHoldsClaim !== undefined;

  const isMine = useCallback(
    (claimedBy: string): boolean =>
      practice ? claimedBy === DEMO_IDENTITY : login !== null && claimedBy.toLowerCase() === login.toLowerCase(),
    [login, practice],
  );

  // The Copilot callback's outcome is shown once: a reload must not show it again.
  useEffect(() => {
    if (outcome === null) {
      return;
    }
    const url = new URL(window.location.href);
    for (const key of ['started', 'start_error', 'status']) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, [outcome]);

  // So is the repo callback's ("Get started", "Refresh your copy", "Send for review").
  useEffect(() => {
    if (repoOutcome === null) {
      return;
    }
    const url = new URL(window.location.href);
    for (const key of REPO_OUTCOME_PARAMS) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, [repoOutcome]);

  // The task, its criteria, and who holds it.
  useEffect(() => {
    if (!validTask) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setArchive(null);
    setFailureCode(null);
    void fetchTaskDetail(taskId, identified)
      .then((result) => {
        if (cancelled) {
          return;
        }
        const card = result.data.task;
        setDetail(result.data);
        setTakenBy(null);
        if (card.status === 'claimed' && card.claimedBy !== undefined) {
          if (!(result.data.viewerHoldsClaim ?? isMine(card.claimedBy))) {
            setLease(null);
            setTakenBy(card.claimedBy);
          } else if (card.leaseEndsAt !== undefined) {
            pendingClaim.current = null;
            // Already yours: a reload lands back on the agent step, not on a
            // Claim button that would only bounce.
            setLease({
              leaseEndsAt: card.leaseEndsAt,
              leaseHours: LEASE_HOURS_BY_SIZE[card.size],
              practice: result.degraded,
            });
          }
        }
        setLoading(false);
      })
      .catch(async (error: unknown) => {
        // Live: no task, no Claim button. Offering one against a task we could
        // not read would hand out a lease nobody is holding.
        if (cancelled) {
          return;
        }
        setDetail(null);
        // A task the API doesn't have (any more) is an answer, not a hiccup:
        // the not-found view, with no "Try again" that can never work.
        const code = errorCode(error);
        if (['claim_reconciliation_required', 'task_not_found', 'task_unlinked', 'already_shipped'].includes(code)) {
          const history = await fetchStatus(taskId, identified).catch(() => null);
          if (cancelled) return;
          if (history?.data.archived) setArchive(history.data);
        }
        setFailureCode(code);
        setFailed(code !== 'task_not_found');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, validTask, identified, isMine, attempt]);

  // The task read again quietly, keeping the page as it is: the copy, and
  // whether there is anything to send for review yet.
  useEffect(() => {
    if (detailCheck === 0 || !validTask) {
      return;
    }
    let cancelled = false;
    setChecking(true);
    void fetchTaskDetail(taskId, identified)
      .then((result) => {
        if (!cancelled) {
          setDetail(result.data);
        }
      })
      .catch(() => {
        // The last answer stays on screen; the next check may do better.
      })
      .finally(() => {
        if (!cancelled) {
          setChecking(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [detailCheck, taskId, identified, validTask]);

  // Back on the tab after a while: the agent may have pushed in the meantime.
  useEffect(() => {
    if (!holding) {
      return;
    }
    let lastRead = Date.now();
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible' && Date.now() - lastRead >= DETAIL_RECHECK_MS) {
        lastRead = Date.now();
        setDetailCheck((current) => current + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [holding]);

  // Which agents FORGE can start for you, once it's yours.
  useEffect(() => {
    if (!holding) {
      return;
    }
    let cancelled = false;
    void fetchRails(identified)
      .then((result) => {
        if (!cancelled) {
          setRails(result.data);
          setRailsFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRailsFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [holding, identified]);

  // Watch: the status every 15 s while the tab is visible, backing off on failures.
  useEffect(() => {
    if (!holding) {
      return;
    }
    let cancelled = false;
    let inFlight = false;
    let delay = POLL_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = (): void => {
      timer = undefined;
      if (cancelled || inFlight || document.visibilityState !== 'visible') {
        // Hidden: stop here; becoming visible starts it again.
        return;
      }
      inFlight = true;
      void fetchStatus(taskId, identified)
        .then((result) => {
          if (cancelled) {
            return;
          }
          const { holder } = result.data;
          if (!result.degraded && (holder === undefined || (governed ? result.data.leaseId === undefined : !isMine(holder)))) {
            // Not yours any more: released (from another tab, say) or out of
            // time, or someone else's now. Back to "Take it on", and no
            // further polling: the agent sections go with the lease.
            setLease(null);
            setStatus(null);
            setChecks(null);
            setRails(null);
            setTakenBy(holder ?? null);
            setLost(true);
            return;
          }
          setStatus(result.data);
          setStatusFailed(false);
          delay = POLL_MS;
          // A new stage (the agent pushed, a pull request turned up): the task's
          // own answer (its copy, anything to send for review) may have moved too.
          if (lastStage.current !== null && lastStage.current !== result.data.stage) {
            setDetailCheck((current) => current + 1);
          }
          lastStage.current = result.data.stage;
        })
        .catch(() => {
          // Live: the last stage we were told about stays on screen, and it
          // stops being described as current. Nothing advances on its own.
          if (!cancelled) {
            setStatusFailed(true);
            delay = Math.min(delay * 2, MAX_BACKOFF_MS);
          }
        })
        .finally(() => {
          inFlight = false;
          if (!cancelled) {
            timer = setTimeout(tick, delay);
          }
        });
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible' && !inFlight) {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        tick();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [holding, taskId, identified, isMine, governed, refresh]);

  // Once a pull request exists, its checks.
  const wantsChecks = status !== null && (status.prUrl !== undefined || CHECKED_STAGES.has(status.stage));
  useEffect(() => {
    if (!holding || !wantsChecks) {
      return;
    }
    let cancelled = false;
    void fetchChecks(taskId, identified)
      .then((result) => {
        if (!cancelled) {
          setChecks(result.data);
        }
      })
      .catch(() => {
        // The last checks we read stay on screen; the status says the rest.
      });
    return () => {
      cancelled = true;
    };
  }, [holding, wantsChecks, taskId, identified, status]);

  // After a claim, keyboard and screen-reader users land on what it opened: step 1.
  useEffect(() => {
    if (lease !== null && focusHandoff.current) {
      focusHandoff.current = false;
      document.getElementById('copy-title')?.focus();
    }
  }, [lease]);

  const onClaim = useCallback(() => {
    if (!demo && pendingClaim.current?.taskId !== taskId) {
      pendingClaim.current = { taskId, id: crypto.randomUUID() };
    }
    setClaiming(true);
    void claimTask(taskId, pendingClaim.current?.id)
      .then((result) => {
        pendingClaim.current = null;
        focusHandoff.current = true;
        setLease({ leaseId: result.data.leaseId, leaseEndsAt: result.data.leaseEndsAt, leaseHours: result.data.leaseHours, practice: result.degraded });
        setTakenBy(null);
        setLost(false);
        toast.push(
          result.degraded
            ? 'Practice claim only — nothing was saved.'
            : `It's yours for the next ${result.data.leaseHours} hours.`,
          'ok',
        );
      })
      .catch((error: unknown) => {
        if (!mayHaveHappened(error)) pendingClaim.current = null;
        if (error instanceof ConflictError && error.code === 'already_claimed') {
          setTakenBy(error.claimedBy ?? 'Someone else');
          toast.push(describeClaimError('already_claimed'), 'warn');
          return;
        }
        if (mayHaveHappened(error)) {
          // No answer is not a "no": the claim may have landed. The task, read
          // again, says whether it is yours.
          toast.push(describeClaimError('upstream_timeout'), 'warn');
          setAttempt((current) => current + 1);
          return;
        }
        // No lease, no countdown, no agents: the claim did not happen and
        // there is nothing anywhere that will finish it later.
        const expected = error instanceof ConflictError || RULES.has(errorCode(error));
        toast.push(describeClaimError(failureOf(error)), expected ? 'warn' : 'danger');
      })
      .finally(() => {
        setClaiming(false);
      });
  }, [demo, taskId, toast]);

  const onRelease = useCallback(async (): Promise<boolean> => {
    try {
      const result = await releaseTask(taskId, lease?.leaseId ?? status?.leaseId);
      setLease(null);
      setStatus(null);
      setStatusFailed(false);
      setChecks(null);
      setRails(null);
      toast.push(result.degraded ? 'Practice: released. Nothing was saved.' : 'Released. The task is back on the board.', 'ok');
      setAttempt((current) => current + 1);
      return true;
    } catch (error) {
      if (mayHaveHappened(error)) {
        // No answer is not a "no": the release may have gone through. The
        // status, read again now, says whether the task is still yours.
        toast.push(describeTaskError('upstream_timeout', taskId), 'warn');
        setRefresh((current) => current + 1);
        return false;
      }
      toast.push(describeTaskError(failureOf(error), taskId), 'danger');
      return false;
    }
  }, [taskId, toast, lease?.leaseId, status?.leaseId]);

  /** Read the status again now (after a start, say), rather than at the next poll. */
  const readStatusNow = useCallback(() => {
    setRefresh((current) => current + 1);
  }, []);

  const onOpened = useCallback(() => {
    setTimeout(readStatusNow, AFTER_OPEN_MS);
  }, [readStatusNow]);

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  /** "Check again" in step 3: the task and its status, read now. */
  const checkAgain = useCallback(() => {
    setDetailCheck((current) => current + 1);
    readStatusNow();
  }, [readStatusNow]);

  /** The practice app made (or refreshed) its pretend copy. */
  const onPracticeCopy = useCallback(
    (copy: RepoCopy) => {
      setDetail((current) => (current === null ? current : { ...current, copy }));
      readStatusNow();
    },
    [readStatusNow],
  );

  if (loading) {
    return (
      <main className="page">
        <div className="card stack" aria-busy="true">
          <p className="loading-line">
            <span className="spinner" aria-hidden="true" />
            Opening the task…
          </p>
          <div className="skeleton" style={{ width: '55%' }} />
          <div className="skeleton" style={{ width: '80%' }} />
          <div className="skeleton" style={{ width: '35%' }} />
        </div>
      </main>
    );
  }

  if (archive !== null) {
    return (
      <main className="page stack">
        <Link href="/contribute">← All tasks</Link>
        <h1 className="page-title">Task #{archive.taskId} history</h1>
        <p>{archive.detail}</p>
        {archive.prUrl && <a href={archive.prUrl}>View merged pull request</a>}
        <ol>{archive.events.map((event, i) => (
          <li key={i}><time dateTime={event.at}>{event.at}</time> {event.message}</li>
        ))}</ol>
      </main>
    );
  }

  if (failed) {
    return (
      <main className="page stack">
        <h1 className="page-title">We can&apos;t open that task just now</h1>
        <div className="card stack" role="alert">
          <p className="muted">
            {failureCode === 'task_unlinked' || failureCode === 'claim_reconciliation_required'
              ? describeTaskError(failureCode, taskId)
              : 'The details would not load. Try opening this task again.'}
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={retry}>
              Try again
            </button>
            <Link href="/contribute" className="btn btn-ghost">
              Back to the task list
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (detail === null) {
    return (
      <main className="page stack">
        <h1 className="page-title">This task doesn&apos;t exist (any more)</h1>
        <p className="muted">It may have shipped already, or the link has a typo in it.</p>
        <p>
          <Link href="/contribute" className="btn">
            Back to the task list
          </Link>
        </p>
      </main>
    );
  }

  const { task, acceptanceCriteria, brief, copy } = detail;
  const reward = rewardLabel(task.rewardClass);
  const selection = selectionLabel(task);
  const restricted = Boolean(task.selection?.restriction);
  const signInHref = `/signin?${new URLSearchParams({ next: `/contribute/task/${task.id}` }).toString()}`;
  const startRails = (rails?.rails ?? []).filter((rail) => rail.mode === 'start' && rail.enabled);
  const agentStart = flags?.agent_start === true;
  // Anyone can link here with `?started=copilot`: it is said only when the status backs it up.
  const shownOutcome =
    outcome === null || outcome.kind === 'error'
      ? outcome
      : status !== null && startedSince(status, outcome.rail, Date.now() - STARTED_WINDOW_MS)
        ? outcome
        : null;
  // The same goes for `?copy=ready` (the task shows the copy) and `?review=sent` (the status shows the pull request).
  const shownRepoOutcome =
    repoOutcome === null || repoOutcome.kind === 'error'
      ? repoOutcome
      : repoOutcome.kind === 'copied'
        ? copy !== undefined
          ? repoOutcome
          : null
        : reviewSentBy(status, repoOutcome.pr)
          ? repoOutcome
          : null;
  const practiceRun = practice || (lease?.practice ?? false);
  /** The steps around the agent can do something here: live with the OAuth App set up, or practising. */
  const repoUsable = practiceRun || repoSetup;

  return (
    <main className="page stack-lg">
      <div>
        <Link href="/contribute" className="faint">
          ← All tasks
        </Link>
        <h1 className="page-title" style={{ marginTop: 10 }}>
          {task.civilianSummary}
        </h1>
        <p className="task-title" style={{ marginTop: 6 }}>
          {task.title}
        </p>
        <div className="row" style={{ marginTop: 12 }}>
          <RunEstimate size={task.size} />
          {reward !== null && <Chip tone="accent">{reward}</Chip>}
          <Chip>{task.selection?.beta ? `Suggested experience: ${task.tierFloor}` : tierFloorLabel(task.tierFloor)}</Chip>
          {selection && !restricted && <Chip>{selection}</Chip>}
          {lease !== null && <LeaseCountdown leaseEndsAt={lease.leaseEndsAt} leaseHours={lease.leaseHours} />}
        </div>
      </div>

      <section className="card stack">
        <h2 className="section-title">What done looks like</h2>
        {acceptanceCriteria.length === 0 ? (
          <p className="muted">The details for this one are still being written. Check back shortly.</p>
        ) : (
          <ul className="checklist">
            {acceptanceCriteria.map((criterion) => (
              <li key={criterion}>{criterion}</li>
            ))}
          </ul>
        )}
        {task.selection?.beta && (
          <p>
            <a href={task.url}>Task specification</a>
            {' · '}
            <a href="https://github.com/verastd/forge-app/blob/main/AGENTS.md">Developer instructions</a>
          </p>
        )}
        <p className="faint">
          Your agent has to satisfy every line before a maintainer ever sees it. The checks decide, not
          us.
        </p>
      </section>

      {lease === null ? (
        <section className="card stack" aria-labelledby="take-title">
          <h2 id="take-title">Take it on</h2>
          {shownOutcome !== null && <CallbackOutcome outcome={shownOutcome} appSlug={appSlug} />}
          {shownRepoOutcome !== null && <RepoOutcomeNote outcome={shownRepoOutcome} />}
          {lost && (
            <p className="muted" role="status">
              This task isn&apos;t yours any more: it was released, or its time ran out. Anything your
              agent pushed is still in your copy.
            </p>
          )}
          {restricted && takenBy === null ? (
            <p className="muted" role="status">{selection}</p>
          ) : takenBy !== null ? (
            <p className="muted">
              {takenBy} is on this one right now. If they run out of time it comes back to the list.
            </p>
          ) : (
            <p className="muted">
              Claiming holds the task for you so nobody doubles up. You can hand it back any time —
              nothing bad happens if you change your mind.
            </p>
          )}
          <div className="row">
            {signedIn ? (
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={onClaim}
                disabled={claiming || takenBy !== null || restricted}
                aria-busy={claiming || undefined}
              >
                {claiming && <span className="spinner" aria-hidden="true" />}
                {claiming ? 'Claiming…' : 'Claim this'}
              </button>
            ) : (
              takenBy === null && !restricted && (
                <Link href={signInHref} className="btn btn-primary btn-lg">
                  {task.selection?.reservedFor ? `Sign in as @${task.selection.reservedFor} to claim` : 'Sign in to claim'}
                </Link>
              )
            )}
            {(takenBy !== null || restricted) && (
              <Link href="/contribute" className="btn btn-ghost">
                Find another
              </Link>
            )}
          </div>
          {!signedIn && takenBy === null && !restricted && (
            <p className="faint">
              {task.selection?.beta ? 'Sign in with your invited GitHub account to claim.' : 'Sign in with GitHub to claim this task.'}
            </p>
          )}
        </section>
      ) : (
        <>
          {shownRepoOutcome !== null && <RepoOutcomeNote outcome={shownRepoOutcome} />}
          <CopyStep
            taskId={task.id}
            practice={practiceRun}
            available={repoSetup}
            copy={copy}
            onPracticeCopy={onPracticeCopy}
          />
          <AgentHandoff
            taskId={task.id}
            brief={brief}
            login={login}
            // The practice copy is pretend: no link may name it.
            copy={practiceRun ? null : (copy?.fullName ?? null)}
            copyStep={repoUsable ? (copy === undefined ? 'get-started' : 'refresh') : 'none'}
            appSlug={appSlug}
            practice={practiceRun}
            agentStart={agentStart}
            connector={flags?.mcp_connector === true}
            startRails={startRails}
            vault={rails?.vault ?? false}
            railsLoaded={rails !== null}
            railsFailed={railsFailed}
            outcome={shownOutcome}
            onStarted={readStatusNow}
            onCheck={readStatusNow}
            onOpened={onOpened}
          />
          {repoUsable && (
            <ReviewStep
              taskId={task.id}
              practice={practiceRun}
              hasCopy={copy !== undefined}
              state={reviewState(detail, status, practiceRun)}
              pullRequest={upstreamPullRequest(status)}
              checking={checking}
              onPracticeSent={readStatusNow}
              onCheckAgain={checkAgain}
            />
          )}
        </>
      )}

      {lease !== null && (
        <TaskProgress
          taskId={task.id}
          status={status}
          statusFailed={statusFailed}
          checks={checks}
          practice={practiceRun}
          sendsForReview={repoUsable && copy !== undefined}
          onRelease={onRelease}
          onChange={readStatusNow}
        />
      )}
    </main>
  );
}
