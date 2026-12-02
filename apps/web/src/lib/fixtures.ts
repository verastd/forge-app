/** Profile and lease defaults for the practice account. */

import type { ContributorProfile, Size, TaskCard } from '@forge/shared';

/** A task card plus the acceptance criteria the detail page renders. */
export interface TaskFixture extends TaskCard {
  acceptanceCriteria: string[];
}

/** Lease length by size class — mirrors `LEASE_HOURS_BY_SIZE` in the API. */
export const LEASE_HOURS_BY_SIZE: Record<Size, number> = { XS: 48, S: 48, M: 96 };

/**
 * Who holds a task the practice account claimed, and whose sample record /me
 * shows. The real Bridge acts as the signed-in GitHub user (PRD I.5); this is
 * deliberately no GitHub login (it has a space), so a task some real account
 * holds, read from a live API, can never pass for the practice account's. The
 * practice account has no fork either, so its brief and links name none.
 */
export const DEMO_IDENTITY = 'Practice account';

/* --- profile --------------------------------------------------------------- */

const DAY_MS = 24 * 60 * 60 * 1000;

function isoDaysFromNow(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Mirrors the API's demo profile, with the countdowns anchored to right now. */
export function profileFixture(): ContributorProfile {
  return {
    login: DEMO_IDENTITY,
    tier: 'T0',
    merged: 1,
    survivalRate: 1,
    pendingRewards: [
      {
        pr: 1,
        rewardClass: 'R1',
        survivalEndsAt: isoDaysFromNow(12),
      },
    ],
    ledger: [
      { kind: 'claim', refIssue: 3, points: 0, at: isoDaysFromNow(-5) },
      { kind: 'merge', refPr: 1, refIssue: 3, points: 1, at: isoDaysFromNow(-2) },
      { kind: 'reward_pending', refPr: 1, refIssue: 3, points: 0, at: isoDaysFromNow(-2) },
    ],
  };
}
