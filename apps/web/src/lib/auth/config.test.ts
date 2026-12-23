import { afterEach, describe, expect, it, vi } from 'vitest';

import { personaKey, testPersonas } from './config';

const KEY = 'staging-tester-key-0123456789abcdef';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('test personas on the web', () => {
  it('are off without the switch', () => {
    vi.stubEnv('FORGE_TEST_PERSONAS', '');
    vi.stubEnv('FORGE_TEST_PERSONAS_KEY', KEY);
    expect(testPersonas()).toBe(false);
  });

  it('are off without a long enough tester key', () => {
    vi.stubEnv('FORGE_TEST_PERSONAS', '1');
    vi.stubEnv('FORGE_TEST_PERSONAS_KEY', 'short');
    expect(personaKey()).toBeNull();
    expect(testPersonas()).toBe(false);
  });

  it('are on with both', () => {
    vi.stubEnv('FORGE_TEST_PERSONAS', '1');
    vi.stubEnv('FORGE_TEST_PERSONAS_KEY', KEY);
    expect(personaKey()).toBe(KEY);
    expect(testPersonas()).toBe(true);
  });
});
