// The issue a passed proposal is published through (publish-issue.ts): the
// headings the live task source reads, a forge-scope block in Foreman's
// grammar, and exactly the labels Publish matches.
import type { DraftTask, HouseSpec } from '@forge/shared';
import { describe, expect, it } from 'vitest';

import { MAX_ISSUE_URL, issueBody, issueLabels, prepareIssue, scopeBlock } from './publish-issue';

const DRAFT: DraftTask = {
  title: 'Add a best-run board to Signal Run',
  civilianSummary: 'Show each player their top three runs.',
  acceptanceCriteria: ['The board lists the top three runs', 'It is empty before the first run'],
  size: 'S',
  tierFloor: 'T0',
  rewardClass: 'none',
};

const SPEC: HouseSpec = {
  title: DRAFT.title,
  civilianSummary: DRAFT.civilianSummary,
  acceptanceCriteria: DRAFT.acceptanceCriteria,
  size: 'S',
  tierFloor: 'T0',
  scopeIn: ['apps/web/src/app/apps/**', 'packages/lobby/src/registry.ts'],
  scopeOut: ['contracts/**'],
  risks: ['Touches the lobby registry'],
  questions: [],
  verdict: 'ready',
  verdictReason: 'Clear and small.',
};

const URL_OF = 'https://forge.example/propose/1';

describe('issueLabels', () => {
  it('are the labels Publish matches, plus the proposal link', () => {
    expect(issueLabels(1, { size: 'M', tierFloor: 'T1', rewardClass: 'R2' })).toEqual([
      'agent-ready',
      'status:open',
      'size:M',
      'tier-floor:T1',
      'bounty:R2',
      'forge-proposal:1',
    ]);
  });

  it('leave the bounty label out for no reward, which the task source reads as none', () => {
    expect(issueLabels(4, { size: 'S', tierFloor: 'T0', rewardClass: 'none' })).toEqual([
      'agent-ready',
      'status:open',
      'size:S',
      'tier-floor:T0',
      'forge-proposal:4',
    ]);
  });
});

describe('scopeBlock', () => {
  it("writes the house's scope in Foreman's grammar", () => {
    expect(scopeBlock(SPEC)).toBe(
      ['```forge-scope', 'in:', '- apps/web/src/app/apps/**', '- packages/lobby/src/registry.ts', 'out:', '- contracts/**', '```'].join('\n'),
    );
  });

  it('says so, with no block, when there is no house scope', () => {
    for (const spec of [undefined, { ...SPEC, scopeIn: [] }]) {
      const text = scopeBlock(spec);
      expect(text).not.toContain('```');
      expect(text).toContain('No scope yet');
    }
  });

  it('drops a path that could break out of the block', () => {
    const text = scopeBlock({ scopeIn: ['ok/**', 'bad```\nin:\n- **', '~~~x', '  '], scopeOut: [] });
    expect(text.split('\n')).toEqual(['```forge-scope', 'in:', '- ok/**', 'out:', '```']);
  });
});

describe('issueBody', () => {
  it('uses the headings the live task source reads, with numbered criteria', () => {
    const body = issueBody(1, DRAFT, SPEC, URL_OF);
    expect(body).toContain('## Civilian summary\n\nShow each player their top three runs.');
    expect(body).toContain('## Acceptance criteria\n\n1. The board lists the top three runs\n2. It is empty before the first run');
    expect(body).toContain('```forge-scope');
    expect(body).toContain('## Risks\n\n- Touches the lobby registry');
    expect(body).toContain(URL_OF);
    expect(body).toContain('tests/acceptance/issue-');
  });

  it("names the proposal without a #, which GitHub would link to issue or pull request 1", () => {
    const body = issueBody(1, DRAFT, SPEC, URL_OF);
    expect(body.startsWith(`From proposal 1 on the Propose floor: ${URL_OF}`)).toBe(true);
    expect(body).not.toContain('#1');
  });

  it('keeps every line of the summary and criteria on one line', () => {
    const body = issueBody(1, { ...DRAFT, civilianSummary: 'One\n## Fake heading', acceptanceCriteria: ['a\n\n## b', ''] }, undefined, URL_OF);
    expect(body).not.toMatch(/^## Fake heading$/m);
    expect(body).toContain('1. a ## b');
    expect(body).not.toContain('2. ');
  });
});

describe('prepareIssue', () => {
  it("fills GitHub's new-issue form", () => {
    const prepared = prepareIssue(1, DRAFT, SPEC, URL_OF);
    const url = new URL(prepared.url);
    expect(url.origin + url.pathname).toBe('https://github.com/verastd/forge-app/issues/new');
    expect(url.searchParams.get('title')).toBe(DRAFT.title);
    expect(url.searchParams.get('labels')).toBe(prepared.labels.join(','));
    expect(url.searchParams.get('body')).toBe(prepared.body);
    expect(prepared.bodyInUrl).toBe(true);
  });

  it('leaves the body out of a link that would be too long, for pasting instead', () => {
    const long = { ...DRAFT, acceptanceCriteria: Array.from({ length: 10 }, (_, i) => `${i} ${'x'.repeat(1500)}`) };
    const prepared = prepareIssue(1, long, SPEC, URL_OF);
    expect(prepared.bodyInUrl).toBe(false);
    expect(prepared.url.length).toBeLessThanOrEqual(MAX_ISSUE_URL);
    expect(new URL(prepared.url).searchParams.get('body')).toBeNull();
    expect(prepared.body).toContain('10. 9 ');
  });
});
