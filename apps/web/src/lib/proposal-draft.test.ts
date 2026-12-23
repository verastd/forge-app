// The new-proposal form's kept draft (proposal-draft.ts): it survives a
// sign-in and a reload, expires, never breaks the form when storage fails,
// and a `?about=` subject only ever fills an empty title, cleaned.
import { PROPOSAL_LIMITS } from '@forge/shared';
import { describe, expect, it } from 'vitest';

import { ABOUT_MAX, DRAFT_KEY, DRAFT_TTL_MS, aboutTitle, clearDraft, readDraft, writeDraft } from './proposal-draft';

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

function brokenStorage(): Storage {
  const fail = () => {
    throw new Error('blocked');
  };
  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail };
}

const NOW = 1_797_990_000_000;

describe('readDraft and writeDraft', () => {
  it('keep a draft and give it back', () => {
    const storage = memoryStorage();
    writeDraft(storage, { title: 'A best-run board', pitch: 'Top three runs.' }, NOW);
    expect(readDraft(storage, NOW + 1000)).toEqual({ title: 'A best-run board', pitch: 'Top three runs.' });
  });

  it('keep a draft with only a pitch', () => {
    const storage = memoryStorage();
    writeDraft(storage, { title: '', pitch: 'Just the idea so far.' }, NOW);
    expect(readDraft(storage, NOW)).toEqual({ title: '', pitch: 'Just the idea so far.' });
  });

  it('forget a draft once both fields are empty', () => {
    const storage = memoryStorage();
    writeDraft(storage, { title: 'x', pitch: '' }, NOW);
    writeDraft(storage, { title: '  ', pitch: '\n' }, NOW);
    expect(storage.getItem(DRAFT_KEY)).toBeNull();
    expect(readDraft(storage, NOW)).toBeNull();
  });

  it('let a draft expire after the TTL, and forget it', () => {
    const storage = memoryStorage();
    writeDraft(storage, { title: 'Old', pitch: 'Old idea' }, NOW);
    expect(readDraft(storage, NOW + DRAFT_TTL_MS)).not.toBeNull();
    expect(readDraft(storage, NOW + DRAFT_TTL_MS + 1)).toBeNull();
    expect(storage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('refuse a draft saved in the future', () => {
    const storage = memoryStorage();
    writeDraft(storage, { title: 'Later', pitch: '' }, NOW + 60_000);
    expect(readDraft(storage, NOW)).toBeNull();
  });

  it.each([
    'not json',
    'null',
    '[]',
    JSON.stringify({ title: 1, pitch: 'x', savedAt: NOW }),
    JSON.stringify({ title: 'x', pitch: 'y' }),
    JSON.stringify({ title: '', pitch: '', savedAt: NOW }),
  ])('forget something that is not a usable draft: %s', (raw) => {
    const storage = memoryStorage();
    storage.setItem(DRAFT_KEY, raw);
    expect(readDraft(storage, NOW)).toBeNull();
    expect(storage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('do nothing, and never throw, without usable storage', () => {
    expect(readDraft(null, NOW)).toBeNull();
    expect(() => writeDraft(null, { title: 'x', pitch: 'y' }, NOW)).not.toThrow();
    const broken = brokenStorage();
    expect(readDraft(broken, NOW)).toBeNull();
    expect(() => writeDraft(broken, { title: 'x', pitch: 'y' }, NOW)).not.toThrow();
    expect(() => writeDraft(broken, { title: '', pitch: '' }, NOW)).not.toThrow();
    expect(() => clearDraft(broken)).not.toThrow();
  });
});

describe('clearDraft', () => {
  it('forgets the draft', () => {
    const storage = memoryStorage();
    writeDraft(storage, { title: 'On the floor', pitch: 'Done' }, NOW);
    clearDraft(storage);
    expect(readDraft(storage, NOW)).toBeNull();
    expect(() => clearDraft(null)).not.toThrow();
  });
});

describe('aboutTitle', () => {
  it('fills a title from the subject', () => {
    expect(aboutTitle('Signal Run')).toBe('Suggestion for Signal Run');
  });

  it('is null without a usable subject', () => {
    expect(aboutTitle(null)).toBeNull();
    expect(aboutTitle('')).toBeNull();
    expect(aboutTitle('   \n\t ')).toBeNull();
    expect(aboutTitle('\u202e\u200b')).toBeNull();
  });

  it('drops control and direction characters and collapses space', () => {
    expect(aboutTitle('  The\u0000 Data\n\napp \u202eevil ')).toBe('Suggestion for The Data app evil');
  });

  it('cuts a long subject to ABOUT_MAX code points and stays within the title limit', () => {
    const title = aboutTitle('😀'.repeat(200));
    expect(title).not.toBeNull();
    expect(Array.from(title ?? '').length).toBe('Suggestion for '.length + ABOUT_MAX);
    expect(Array.from(title ?? '').length).toBeLessThanOrEqual(PROPOSAL_LIMITS.title);
  });
});
