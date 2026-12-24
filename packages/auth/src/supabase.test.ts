import { describe, expect, it } from 'vitest';

import {
  AuthError,
  discordHandle,
  exchangeSupabaseCode,
  isDiscordLogin,
  isDiscordSub,
  isGitHubSession,
  isSupabaseProvider,
  memberFromSupabaseUser,
  memberId,
  mintApiAssertion,
  openSession,
  openTransaction,
  sealSession,
  sealTransaction,
  supabaseAuthorizeUrl,
  supabaseBaseUrl,
} from './index.js';
import type { FetchLike } from './index.js';

const NOW = 1_800_000_000;
const SECRET = 'current-session-secret-0123456789abcdef';
const STATE = 'Xq3vG0b1k9Zr8dT2yWc4nHs6uJm5pLf7aEo-_iRkQzA';
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const URL_ = 'https://abcdefghijklmnop.supabase.co';
const ANON = 'sb_publishable_test-key';
const CODE = 'supabase-code-must-never-leak-0001';
const TOKEN = 'supabase-access-token-must-never-leak-0002';

const GITHUB_IDENTITY = {
  provider: 'github',
  identity_data: {
    provider_id: '583231',
    sub: '583231',
    user_name: 'octocat',
    full_name: 'The Octocat',
    avatar_url: 'https://avatars.githubusercontent.com/u/583231?v=4',
    email_verified: true,
  },
};
const DISCORD_IDENTITY = {
  provider: 'discord',
  identity_data: {
    provider_id: '80351110224678912',
    full_name: 'nelly',
    name: 'nelly#0',
    custom_claims: { global_name: 'Nelly Furtado' },
    avatar_url: 'https://cdn.discordapp.com/avatars/80351110224678912/abc.png',
    email_verified: true,
  },
};

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(responses: Array<() => Response>): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next === undefined) throw new Error('unexpected fetch');
    return next();
  };
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function failure(promise: Promise<unknown>): Promise<AuthError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AuthError) return error;
    throw error;
  }
  throw new Error('expected an AuthError');
}

describe('supabaseBaseUrl', () => {
  it('takes a bare https project URL and nothing else', () => {
    expect(supabaseBaseUrl(`${URL_}/`)).toBe(URL_);
    expect(supabaseBaseUrl(` ${URL_} `)).toBe(URL_);
    expect(supabaseBaseUrl(undefined)).toBeNull();
    expect(supabaseBaseUrl('')).toBeNull();
    expect(supabaseBaseUrl('not a url')).toBeNull();
    expect(supabaseBaseUrl('http://abc.supabase.co')).toBeNull();
    expect(supabaseBaseUrl(`${URL_}/auth/v1`)).toBeNull();
    expect(supabaseBaseUrl(`${URL_}?x=1`)).toBeNull();
    expect(supabaseBaseUrl('https://user:pw@abc.supabase.co')).toBeNull();
  });
});

describe('supabaseAuthorizeUrl', () => {
  it('asks for the PKCE code flow with the provider and callback', () => {
    const url = new URL(
      supabaseAuthorizeUrl({
        url: URL_,
        provider: 'discord',
        redirectTo: 'https://forge.example/auth/supabase/callback',
        codeChallenge: CHALLENGE,
      }),
    );
    expect(url.origin + url.pathname).toBe(`${URL_}/auth/v1/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      provider: 'discord',
      redirect_to: 'https://forge.example/auth/supabase/callback',
      code_challenge: CHALLENGE,
      code_challenge_method: 's256',
    });
  });

  it('knows only GitHub and Discord', () => {
    expect(isSupabaseProvider('github')).toBe(true);
    expect(isSupabaseProvider('discord')).toBe(true);
    expect(isSupabaseProvider('google')).toBe(false);
    expect(isSupabaseProvider(null)).toBe(false);
  });
});

describe('memberFromSupabaseUser', () => {
  it('signs a GitHub identity in exactly as FORGE’s own GitHub sign-in', () => {
    expect(memberFromSupabaseUser({ identities: [GITHUB_IDENTITY] }, 'github')).toEqual({
      provider: 'github',
      sub: '583231',
      login: 'octocat',
      name: 'The Octocat',
      avatarUrl: 'https://avatars.githubusercontent.com/u/583231?v=4',
    });
  });

  it('signs in with the provider the member chose, whatever else the account links', () => {
    const both = { identities: [DISCORD_IDENTITY, GITHUB_IDENTITY] };
    expect(memberFromSupabaseUser(both, 'github').sub).toBe('583231');
    expect(memberFromSupabaseUser(both, 'discord').sub).toBe('discord:80351110224678912');
  });

  it('refuses a choice the account has no identity for, rather than using another one', () => {
    expect(() => memberFromSupabaseUser({ identities: [GITHUB_IDENTITY] }, 'discord')).toThrow(
      expect.objectContaining({ code: 'supabase_user_failed' }),
    );
    expect(() => memberFromSupabaseUser({ identities: [DISCORD_IDENTITY] }, 'github')).toThrow(
      expect.objectContaining({ code: 'supabase_user_failed' }),
    );
  });

  it('a Discord choice with an unverified email is refused even beside a GitHub identity', () => {
    const unverified = { provider: 'discord', identity_data: { ...DISCORD_IDENTITY.identity_data, email_verified: false } };
    expect(() => memberFromSupabaseUser({ identities: [unverified, GITHUB_IDENTITY] }, 'discord')).toThrow(
      expect.objectContaining({ code: 'supabase_email_unverified' }),
    );
  });

  it('keys a Discord identity discord:<id> with a d. handle', () => {
    const member = memberFromSupabaseUser({ identities: [DISCORD_IDENTITY] }, 'discord');
    expect(member.provider).toBe('discord');
    expect(member.sub).toBe('discord:80351110224678912');
    expect(member.login).toBe(discordHandle('Nelly Furtado', '80351110224678912'));
    expect(member.login).toMatch(/^d\.nelly-furtado-[0-9a-z]{8}$/);
    expect(member.name).toBe('Nelly Furtado');
    expect(isDiscordSub(member.sub) && isDiscordLogin(member.login)).toBe(true);
  });

  it('falls back from global_name to full_name, and to `member` with no usable name', () => {
    const noGlobal = { provider: 'discord', identity_data: { provider_id: '42', full_name: 'Zoë Q', avatar_url: 'http://x' } };
    const member = memberFromSupabaseUser({ identities: [noGlobal] }, 'discord');
    expect(member.name).toBe('Zoë Q');
    expect(member.login).toMatch(/^d\.zoe-q-[0-9a-z]{8}$/);
    expect(member.avatarUrl).toBeNull();
    expect(discordHandle(null, '42')).toMatch(/^d\.member-[0-9a-z]{8}$/);
    expect(discordHandle('!!!', '42')).toBe(discordHandle(null, '42'));
  });

  it('refuses a Discord identity whose email is unverified', () => {
    const unverified = { provider: 'discord', identity_data: { ...DISCORD_IDENTITY.identity_data, email_verified: false } };
    expect(() => memberFromSupabaseUser({ identities: [unverified] }, 'discord')).toThrow(
      expect.objectContaining({ code: 'supabase_email_unverified' }),
    );
  });

  it('never asks GitHub about email', () => {
    const github = { provider: 'github', identity_data: { ...GITHUB_IDENTITY.identity_data, email_verified: false } };
    expect(memberFromSupabaseUser({ identities: [github] }, 'github').sub).toBe('583231');
  });

  it.each([
    [{}],
    [{ identities: 'nope' }],
    [{ identities: [{ provider: 'google', identity_data: { provider_id: '1' } }] }],
    [{ identities: [{ provider: 'github', identity_data: null }] }],
    [{ identities: [{ provider: 'github', identity_data: { provider_id: 'abc', user_name: 'octocat' } }] }],
    [{ identities: [{ provider: 'github', identity_data: { provider_id: '583231', user_name: '-bad-' } }] }],
    [{ identities: [{ provider: 'discord', identity_data: { provider_id: 'x9' } }] }],
  ])('refuses a user with no readable identity: %j', (user) => {
    expect(() => memberFromSupabaseUser(user, 'github')).toThrow(expect.objectContaining({ code: 'supabase_user_failed' }));
    expect(() => memberFromSupabaseUser(user, 'discord')).toThrow(expect.objectContaining({ code: 'supabase_user_failed' }));
  });

  it('reads the GitHub login from preferred_username and the id from sub when that is all there is', () => {
    const github = { provider: 'github', identity_data: { sub: '583231', preferred_username: 'octocat' } };
    expect(memberFromSupabaseUser({ identities: [github] }, 'github')).toMatchObject({ sub: '583231', login: 'octocat', name: null });
  });
});

describe('exchangeSupabaseCode', () => {
  it('trades the code with the verifier, then signs the Supabase session out', async () => {
    const { fetchImpl, calls } = fakeFetch([
      () => json({ access_token: TOKEN, refresh_token: 'r', user: { identities: [GITHUB_IDENTITY] } }),
      () => new Response(null, { status: 204 }),
    ]);
    const member = await exchangeSupabaseCode({ url: URL_, anonKey: ANON, code: CODE, codeVerifier: VERIFIER, provider: 'github', fetchImpl });
    expect(member.sub).toBe('583231');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${URL_}/auth/v1/token?grant_type=pkce`);
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).apikey).toBe(ANON);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ auth_code: CODE, code_verifier: VERIFIER });
    expect(calls[1]!.url).toBe(`${URL_}/auth/v1/logout?scope=local`);
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('still signs out when the user can’t be read, and never leaks the code or token', async () => {
    const { fetchImpl, calls } = fakeFetch([() => json({ access_token: TOKEN, user: { identities: [] } }), () => json({})]);
    const error = await failure(exchangeSupabaseCode({ url: URL_, anonKey: ANON, code: CODE, codeVerifier: VERIFIER, provider: 'github', fetchImpl }));
    expect(error.code).toBe('supabase_user_failed');
    expect(calls).toHaveLength(2);
    expect(error.message).not.toContain(CODE);
    expect(error.message).not.toContain(TOKEN);
  });

  it('shrugs off a failed sign-out', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.includes('/logout')) throw new Error('offline');
      return json({ access_token: TOKEN, user: { identities: [DISCORD_IDENTITY] } });
    };
    const member = await exchangeSupabaseCode({ url: URL_, anonKey: ANON, code: CODE, codeVerifier: VERIFIER, provider: 'discord', fetchImpl });
    expect(member.provider).toBe('discord');
  });

  it.each([
    ['a refusal', () => json({ error: 'invalid_grant', error_description: CODE }, 400)],
    ['no token', () => json({ user: { identities: [GITHUB_IDENTITY] } })],
    ['no user', () => json({ access_token: TOKEN })],
    ['not JSON', () => new Response('<html>', { status: 200 })],
  ])('refuses %s as supabase_exchange_failed', async (_label, respond) => {
    const { fetchImpl } = fakeFetch([respond]);
    const error = await failure(exchangeSupabaseCode({ url: URL_, anonKey: ANON, code: CODE, codeVerifier: VERIFIER, provider: 'github', fetchImpl }));
    expect(error.code).toBe('supabase_exchange_failed');
    expect(error.message).not.toContain(CODE);
  });

  it('refuses an empty code or verifier without calling out', async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    expect((await failure(exchangeSupabaseCode({ url: URL_, anonKey: ANON, code: '', codeVerifier: VERIFIER, provider: 'github', fetchImpl }))).code).toBe(
      'supabase_exchange_failed',
    );
    expect((await failure(exchangeSupabaseCode({ url: URL_, anonKey: ANON, code: CODE, codeVerifier: '', provider: 'github', fetchImpl }))).code).toBe(
      'supabase_exchange_failed',
    );
    expect(calls).toHaveLength(0);
  });
});

describe('Discord members in sessions, assertions and transactions', () => {
  const DISCORD = { sub: 'discord:80351110224678912', login: 'd.nelly-furtado-0abc1234', name: 'Nelly', avatarUrl: null, demo: false };

  it('seals and opens, keyed dc:<id>, and is no GitHub session', async () => {
    const token = await sealSession(DISCORD, SECRET, { now: NOW });
    const session = await openSession(token, [SECRET], { now: NOW + 60 });
    expect(session).toMatchObject(DISCORD);
    expect(memberId(session!)).toBe('dc:80351110224678912');
    expect(isGitHubSession(session!)).toBe(false);
  });

  it('never mixes a Discord sub with another kind of handle', async () => {
    await expect(sealSession({ ...DISCORD, login: 'octocat' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...DISCORD, sub: '583231' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...DISCORD, sub: 'google:1' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...DISCORD, demo: true }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
  });

  it('can call the API', async () => {
    await expect(mintApiAssertion({ sub: DISCORD.sub, login: DISCORD.login }, SECRET, { now: NOW })).resolves.toMatch(/^ey/);
    await expect(mintApiAssertion({ sub: DISCORD.sub, login: 'octocat' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
  });

  it('round-trips a supabase attempt with the provider chosen, and nothing else', async () => {
    for (const provider of ['github', 'discord'] as const) {
      const sealed = await sealTransaction({ state: STATE, verifier: VERIFIER, next: '/propose', purpose: 'supabase', provider }, SECRET, { now: NOW });
      const opened = await openTransaction(sealed, [SECRET], { now: NOW + 10 });
      expect(opened).toMatchObject({ state: STATE, verifier: VERIFIER, next: '/propose', purpose: 'supabase', provider });
    }
    await expect(
      sealTransaction({ state: STATE, verifier: VERIFIER, next: '/', purpose: 'supabase', provider: 'github', taskId: 3 } as never, SECRET, { now: NOW }),
    ).rejects.toThrow(AuthError);
  });

  it.each([
    ['a supabase attempt with no provider', { purpose: 'supabase' }],
    ['a supabase attempt naming google', { purpose: 'supabase', provider: 'google' }],
    ['a GitHub sign-in naming a provider', { provider: 'github' }],
    ['a Google attempt naming a provider', { purpose: 'google', provider: 'discord' }],
  ])('refuses %s', async (_label, extra) => {
    await expect(
      sealTransaction({ state: STATE, verifier: VERIFIER, next: '/', ...extra } as never, SECRET, { now: NOW }),
    ).rejects.toThrow(AuthError);
  });
});
