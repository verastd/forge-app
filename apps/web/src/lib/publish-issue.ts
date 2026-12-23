/**
 * The GitHub issue a passed proposal is published through, written out for
 * the admin (architecture.md "To publish a passed proposal, prepare its
 * scoped issue in that repository and apply `forge-proposal:<proposal
 * number>`"). Until FORGE creates that issue itself, the admin panel shows
 * this text and opens GitHub's new-issue form filled with it, so nobody has to
 * hand-write the Task Spec, its `forge-scope` block or the labels Publish
 * checks.
 *
 * The body follows the Task Spec (forge PRD Appendix B) under the exact
 * headings the live task source reads (`## Civilian summary`, `## Acceptance
 * criteria`: services/bridge.py `_issue_brief`). The scope block is the
 * house's `scopeIn`/`scopeOut` in the Foreman grammar (`in:`/`out:`, one
 * `- <glob>` a line); with no house scope it says so in place of the block, so
 * the issue is never filed with a scope nobody chose. The labels are the ones
 * Publish matches against the saved draft (size, tier floor, bounty) plus
 * `agent-ready`, `status:open` and `forge-proposal:<id>`.
 */

import type { DraftTask, HouseSpec } from '@forge/shared';

export const UPSTREAM_REPO = 'verastd/forge-app';
/** Past this, GitHub's new-issue form is opened without the body, which the admin pastes instead. */
export const MAX_ISSUE_URL = 8000;

export interface PreparedIssue {
  title: string;
  body: string;
  labels: string[];
  /** GitHub's new-issue form, filled. */
  url: string;
  /** The body didn't fit the link: paste it from the panel. */
  bodyInUrl: boolean;
}

/** One line of text with no line breaks, so it can't open a new Markdown block. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** A scope path that is safe inside the `forge-scope` block: one line, no fence characters. */
function scopePath(path: string): string | null {
  const line = oneLine(path);
  return line === '' || line.includes('`') || line.includes('~~~') ? null : line;
}

export function scopeBlock(spec: Pick<HouseSpec, 'scopeIn' | 'scopeOut'> | undefined): string {
  const inPaths = (spec?.scopeIn ?? []).map(scopePath).filter((path): path is string => path !== null);
  const outPaths = (spec?.scopeOut ?? []).map(scopePath).filter((path): path is string => path !== null);
  if (inPaths.length === 0) {
    return 'No scope yet: the house draft has none. Add a `forge-scope` block before you label this issue `agent-ready`, or every pull request for it closes at G0.3.';
  }
  return ['```forge-scope', 'in:', ...inPaths.map((path) => `- ${path}`), 'out:', ...outPaths.map((path) => `- ${path}`), '```'].join('\n');
}

/**
 * No reward has no label: the task source reads a missing `bounty:` label as
 * `none` (services/bridge.py), and the repo has no `bounty:none` label to apply.
 */
export function issueLabels(proposalId: number, draft: Pick<DraftTask, 'size' | 'tierFloor' | 'rewardClass'>): string[] {
  return [
    'agent-ready',
    'status:open',
    `size:${draft.size}`,
    `tier-floor:${draft.tierFloor}`,
    ...(draft.rewardClass === 'none' ? [] : [`bounty:${draft.rewardClass}`]),
    `forge-proposal:${proposalId}`,
  ];
}

export function issueBody(
  proposalId: number,
  draft: Pick<DraftTask, 'civilianSummary' | 'acceptanceCriteria' | 'size' | 'tierFloor' | 'rewardClass'>,
  spec: HouseSpec | undefined,
  proposalUrl: string,
): string {
  const criteria = draft.acceptanceCriteria.map(oneLine).filter((line) => line !== '');
  const risks = (spec?.risks ?? []).map(oneLine).filter((line) => line !== '');
  return [
    `From proposal #${proposalId} on the Propose floor: ${proposalUrl}`,
    '',
    '## Civilian summary',
    '',
    oneLine(draft.civilianSummary),
    '',
    '## Acceptance criteria',
    '',
    ...(criteria.length > 0 ? criteria.map((line, index) => `${index + 1}. ${line}`) : ['No criteria yet.']),
    '',
    '## Acceptance tests',
    '',
    'Commit the tests for these criteria under `tests/acceptance/issue-<this issue number>/` before this task is claimable.',
    '',
    '## Scope',
    '',
    scopeBlock(spec),
    '',
    ...(risks.length > 0 ? ['## Risks', '', ...risks.map((line) => `- ${line}`), ''] : []),
    '## Size, tier floor and reward',
    '',
    `Size ${draft.size}, tier floor ${draft.tierFloor}, reward ${draft.rewardClass}.`,
  ].join('\n');
}

export function prepareIssue(
  proposalId: number,
  draft: Pick<DraftTask, 'title' | 'civilianSummary' | 'acceptanceCriteria' | 'size' | 'tierFloor' | 'rewardClass'>,
  spec: HouseSpec | undefined,
  proposalUrl: string,
): PreparedIssue {
  const title = oneLine(draft.title);
  const body = issueBody(proposalId, draft, spec, proposalUrl);
  const labels = issueLabels(proposalId, draft);
  const base = `https://github.com/${UPSTREAM_REPO}/issues/new`;
  const withBody = `${base}?${new URLSearchParams({ title, labels: labels.join(','), body }).toString()}`;
  if (withBody.length <= MAX_ISSUE_URL) return { title, body, labels, url: withBody, bodyInUrl: true };
  return {
    title,
    body,
    labels,
    url: `${base}?${new URLSearchParams({ title, labels: labels.join(',') }).toString()}`,
    bodyInUrl: false,
  };
}
