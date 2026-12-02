'use client';

/**
 * The Bridge home — Browse (PRD I.2).
 *
 * Plain-language task cards rendered from the same tasks the GitHub-native
 * client sees. The Bridge is a client, never a bypass (PRD §4.9 invariant 1).
 *
 * The repo callback lands here, with `?repo_error=expired`, when GitHub sent
 * someone back with no attempt FORGE could go by (it took too long, or the
 * attempt was another's): there is no task to go back to, so the board says
 * so, once.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { SIZES } from '@forge/shared';
import type { Size, TaskCard as TaskCardType } from '@forge/shared';

import { FilterChip } from '../../components/Chip';
import { useSession } from '../../components/SessionProvider';
import { TaskCard } from '../../components/TaskCard';
import { fetchTasks } from '../../lib/api';
import { SIZE_FILTER_LABEL } from '../../lib/format';
import { describeRepoError } from '../../lib/handoff';

type Filter = 'all' | Size | 'reward';

const FILTERS: ReadonlyArray<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  ...SIZES.map((size) => ({ value: size as Filter, label: SIZE_FILTER_LABEL[size] })),
  { value: 'reward', label: 'Has a reward' },
];

export default function ContributePage() {
  const { session } = useSession();
  const viewer = session && !session.demo ? session.login : null;
  const [tasks, setTasks] = useState<TaskCardType[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);

  // `?repo_error=expired`, said once: read from the address bar (no Suspense
  // boundary needed for that), then dropped from it so a reload doesn't repeat it.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('repo_error') !== 'expired') {
      return;
    }
    setExpired(true);
    url.searchParams.delete('repo_error');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void fetchTasks(viewer !== null)
      .then((result) => {
        if (cancelled) {
          return;
        }
        setTasks(result.data);
        setLoading(false);
      })
      .catch(() => {
        // Keep an upstream failure distinct from a successfully loaded empty board.
        if (cancelled) {
          return;
        }
        setTasks([]);
        setFailed(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, viewer]);

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  const visible = useMemo(() => {
    if (filter === 'all') {
      return tasks;
    }
    if (filter === 'reward') {
      return tasks.filter((task) => task.rewardClass !== 'none');
    }
    return tasks.filter((task) => task.size === filter);
  }, [tasks, filter]);

  return (
    <main className="page stack-lg">
      <div>
        <h1 className="page-title">Help build FORGE</h1>
        <p className="lede">
          Point the coding agent you already pay for at a task. Your tokens, our checks, everyone&apos;s
          app.
        </p>
      </div>

      {expired && (
        <div className="card" role="alert">
          <p className="muted">{describeRepoError('expired')}</p>
        </div>
      )}

      {tasks.length > 0 && (
        <div className="row" role="group" aria-label="Filter tasks">
          {FILTERS.map((option) => (
            <FilterChip
              key={option.value}
              active={filter === option.value}
              onClick={() => {
                setFilter(option.value);
              }}
            >
              {option.label}
            </FilterChip>
          ))}
        </div>
      )}

      {loading ? (
        <div className="card" aria-busy="true">
          <div className="stack">
            <p className="loading-line">
              <span className="spinner" aria-hidden="true" />
              Loading the task board…
            </p>
            <div className="skeleton" style={{ width: '40%' }} />
            <div className="skeleton" style={{ width: '70%' }} />
            <div className="skeleton" style={{ width: '55%' }} />
          </div>
        </div>
      ) : failed ? (
        <div className="card stack" role="alert">
          <h2 className="section-title">We can&apos;t show the tasks just now</h2>
          <p className="muted">
            The list would not load, so we are not showing you one. Nothing on your side has gone
            wrong.
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={retry}>
              Try again
            </button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="card">
          <div className="empty">
            {tasks.length === 0
              ? 'No tasks are available yet.'
              : 'No tasks match this filter. Select All to see the full board.'}
          </div>
        </div>
      ) : (
        <section className="grid" aria-label="Tasks">
          {visible.map((task) => (
            <TaskCard key={task.id} task={task} />
          ))}
        </section>
      )}
    </main>
  );
}
