import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SUPABASE_PROVIDERS, personaKey, supabaseConfig, supabaseProviders, testPersonas } from './config';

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

describe('FORGE_SUPABASE_PROVIDERS', () => {
  const SUPABASE = {
    FORGE_SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co',
    FORGE_SUPABASE_ANON_KEY: 'sb_publishable_test-key',
    FORGE_PUBLIC_ORIGIN: 'https://forge.example',
  };

  it('defaults to Multyverz’s three, in its order, when unset or blank', () => {
    expect(supabaseProviders(undefined)).toEqual(['google', 'discord', 'github']);
    expect(supabaseProviders('')).toEqual(DEFAULT_SUPABASE_PROVIDERS);
    expect(supabaseProviders('  ')).toEqual(DEFAULT_SUPABASE_PROVIDERS);
  });

  it('takes the names it knows, in Multyverz’s order, and ignores the rest', () => {
    expect(supabaseProviders('twitch,github,discord,google')).toEqual(['google', 'discord', 'github', 'twitch']);
    expect(supabaseProviders(' GitHub , twitch ,gitlab,,')).toEqual(['github', 'twitch']);
    expect(supabaseProviders('discord,discord')).toEqual(['discord']);
    expect(supabaseProviders('gitlab,apple')).toEqual([]);
  });

  it('rides on supabaseConfig, which is off when the list names nothing it knows', () => {
    for (const [key, value] of Object.entries(SUPABASE)) vi.stubEnv(key, value);
    vi.stubEnv('FORGE_SUPABASE_PROVIDERS', 'github,twitch');
    expect(supabaseConfig()).toEqual({
      url: SUPABASE.FORGE_SUPABASE_URL,
      anonKey: SUPABASE.FORGE_SUPABASE_ANON_KEY,
      origin: SUPABASE.FORGE_PUBLIC_ORIGIN,
      providers: ['github', 'twitch'],
    });
    vi.stubEnv('FORGE_SUPABASE_PROVIDERS', '');
    expect(supabaseConfig()?.providers).toEqual(['google', 'discord', 'github']);
    vi.stubEnv('FORGE_SUPABASE_PROVIDERS', 'gitlab');
    expect(supabaseConfig()).toBeNull();
  });
});
