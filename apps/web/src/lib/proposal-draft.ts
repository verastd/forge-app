/**
 * The new-proposal form's draft, kept on this device so that nothing typed is
 * lost to a sign-in, a reload or a sign-in somebody cancelled (Multyverz
 * creator onboarding PRD, D1: "A visitor can type the suggestion before
 * signing in, and the draft survives reload and a cancelled sign-in").
 *
 * Only the title and the pitch are kept, in this browser's localStorage, for
 * {@link DRAFT_TTL_MS} at most, and never sent anywhere until the writer puts
 * the proposal on the floor. Storage that can't be used (private windows,
 * blocked storage, a full quota) just means no draft is kept: every function
 * here swallows storage errors, because the form must work without it.
 *
 * `?about=` names what a suggestion is about ("Suggest a change" on an app's
 * tile): a public product name, never anything private, cleaned and cut to
 * fit a title. It only ever fills an empty title, so a draft wins over it.
 */

import { PROPOSAL_LIMITS } from '@forge/shared';

export const DRAFT_KEY = 'forge.proposal-draft.v1';
/** A week: long enough to come back to, short enough not to linger on a shared computer. */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The longest `?about=` subject kept, so the title it fills still has room. */
export const ABOUT_MAX = 60;

export interface DraftText {
  title: string;
  pitch: string;
}

type ReadStore = Pick<Storage, 'getItem' | 'removeItem'>;
type WriteStore = Pick<Storage, 'setItem' | 'removeItem'>;

/** This browser's localStorage, or null when it can't be used at all. */
export function browserStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    const storage = window.localStorage;
    // Reading the length throws where storage is blocked.
    void storage.length;
    return storage;
  } catch {
    return null;
  }
}

function forget(storage: ReadStore | WriteStore): void {
  try {
    storage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to do: no storage, no draft.
  }
}

/**
 * The kept draft, or null when there is none, it is older than the TTL, saved
 * in the future (a clock that moved), or isn't one this version wrote. A
 * draft that can't be used is forgotten.
 */
export function readDraft(storage: ReadStore | null, now: number = Date.now()): DraftText | null {
  if (storage === null) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) {
      const { title, pitch, savedAt } = parsed as Record<string, unknown>;
      const fresh = typeof savedAt === 'number' && savedAt <= now && now - savedAt <= DRAFT_TTL_MS;
      if (fresh && typeof title === 'string' && typeof pitch === 'string' && (title !== '' || pitch !== '')) {
        return { title, pitch };
      }
    }
  } catch {
    // Not JSON: not ours.
  }
  forget(storage);
  return null;
}

/** Keep `draft`, or forget it when both fields are empty. Never throws. */
export function writeDraft(storage: WriteStore | null, draft: DraftText, now: number = Date.now()): void {
  if (storage === null) return;
  if (draft.title.trim() === '' && draft.pitch.trim() === '') {
    forget(storage);
    return;
  }
  try {
    storage.setItem(DRAFT_KEY, JSON.stringify({ title: draft.title, pitch: draft.pitch, savedAt: now }));
  } catch {
    // Quota or blocked storage: the form carries on without a kept draft.
  }
}

/** Forget the kept draft (it is on the floor now). Never throws. */
export function clearDraft(storage: WriteStore | null): void {
  if (storage !== null) forget(storage);
}

/**
 * The title a `?about=` subject fills an empty title with, or null when there
 * is no usable subject. Control and formatting characters go, runs of space
 * become one, and the subject is cut to {@link ABOUT_MAX} code points.
 */
export function aboutTitle(raw: string | null): string | null {
  if (raw === null) return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '') return null;
  const subject = Array.from(cleaned).slice(0, ABOUT_MAX).join('').trim();
  const title = `Suggestion for ${subject}`;
  return Array.from(title).length <= PROPOSAL_LIMITS.title ? title : null;
}
