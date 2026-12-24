import { describe, expect, it } from 'vitest';

import {
  AuthError,
  discordHandle,
  exchangeSupabaseCode,
  fetchGoogleUser,
  googleHandle,
  isDiscordLogin,
  isDiscordSub,
  isGitHubSession,
  isGoogleLogin,
  isGoogleSub,
  isSupabaseProvider,
  isTwitchLogin,
  isTwitchSub,
  memberFromSupabaseUser,
  memberId,
  mintApiAssertion,
  openSession,
  openTransaction,
  sealSession,
  sealTransaction,
  supabaseAuthorizeUrl,
  supabaseBaseUrl,
  SUPABASE_PROVIDERS,
  twitchHandle,
} from './index.js';
import type { FetchLike, SupabaseProvider } from './index.js';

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

const GOOGLE_IDENTITY = {
  provider: 'google',
  identity_data: {
    provider_id: '109876543210987654321',
    sub: '109876543210987654321',
    name: 'Jane Doe',
    full_name: 'Jane Doe',
    email: 'jane@example.com',
    email_verified: true,
    picture: 'https://lh3.googleusercontent.com/a/jane',
    avatar_url: 'https://lh3.googleusercontent.com/a/jane',
    iss: 'https://accounts.google.com',
  },
};
const TWITCH_IDENTITY = {
  provider: 'twitch',
  identity_data: {
    provider_id: '141981764',
    sub: '141981764',
    name: 'twitchdev',
    full_name: 'twitchdev',
    nickname: 'twitchdev',
    custom_claims: { display_name: 'TwitchDev' },
    avatar_url: 'https://static-cdn.jtvnw.net/jtv_user_pictures/twitchdev.png',
    email_verified: true,
  },
};
const ALL_FOUR = [GOOGLE_IDENTITY, DISCORD_IDENTITY, GITHUB_IDENTITY, TWITCH_IDENTITY];
const SUBS: Readonly<Record<SupabaseProvider, string>> = {
  google: 'google:109876543210987654321',
  discord: 'discord:80351110224678912',
  github: '583231',
  twitch: 'twitch:141981764',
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

  it('knows Google, Discord, GitHub and Twitch, in Multyverz’s order, and nothing else', () => {
    expect(SUPABASE_PROVIDERS).toEqual(['google', 'discord', 'github', 'twitch']);
    for (const provider of SUPABASE_PROVIDERS) expect(isSupabaseProvider(provider)).toBe(true);
    expect(isSupabaseProvider('gitlab')).toBe(false);
    expect(isSupabaseProvider('Google')).toBe(false);
    expect(isSupabaseProvider(null)).toBe(false);
    expect(isSupabaseProvider(7)).toBe(false);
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

  it('across all four, each choice signs in as its own identity and no other', () => {
    for (const chosen of SUPABASE_PROVIDERS) {
      const member = memberFromSupabaseUser({ identities: ALL_FOUR }, chosen);
      expect(member.provider).toBe(chosen);
      expect(member.sub).toBe(SUBS[chosen]);
      // Missing the chosen one, the other three never stand in for it.
      const rest = ALL_FOUR.filter((identity) => identity.provider !== chosen);
      expect(() => memberFromSupabaseUser({ identities: rest }, chosen)).toThrow(expect.objectContaining({ code: 'supabase_user_failed' }));
    }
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
    const bare = { provider: 'discord', identity_data: { sub: '43', name: 'Only Name' } };
    expect(memberFromSupabaseUser({ identities: [bare] }, 'discord')).toMatchObject({ sub: 'discord:43', name: 'Only Name' });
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
    [{ identities: [{ provider: 'gitlab', identity_data: { provider_id: '1' } }] }],
    [{ identities: [{ provider: 'github', identity_data: null }] }],
    [{ identities: [{ provider: 'google', identity_data: null }] }],
    [{ identities: [{ provider: 'github', identity_data: { provider_id: 'abc', user_name: 'octocat' } }] }],
    [{ identities: [{ provider: 'github', identity_data: { provider_id: '583231', user_name: '-bad-' } }] }],
    [{ identities: [{ provider: 'discord', identity_data: { provider_id: 'x9' } }] }],
    [{ identities: [{ provider: 'google', identity_data: { provider_id: 'g-1', email_verified: true } }] }],
    [{ identities: [{ provider: 'twitch', identity_data: { provider_id: 'tw1' } }] }],
    [{ identities: [{ provider: 'twitch', identity_data: { name: 'nobody' } }] }],
  ])('refuses a user with no readable identity: %j', (user) => {
    for (const provider of SUPABASE_PROVIDERS) {
      expect(() => memberFromSupabaseUser(user, provider)).toThrow(expect.objectContaining({ code: 'supabase_user_failed' }));
    }
  });

  it('signs a Google identity in exactly as FORGE’s own Google sign-in does for the same account', async () => {
    const viaSupabase = memberFromSupabaseUser({ identities: [GOOGLE_IDENTITY] }, 'google');
    const { fetchImpl } = fakeFetch([
      () =>
        json({
          sub: '109876543210987654321',
          name: 'Jane Doe',
          email: 'jane@example.com',
          email_verified: true,
          picture: 'https://lh3.googleusercontent.com/a/jane',
        }),
    ]);
    const direct = await fetchGoogleUser(TOKEN, fetchImpl);
    const { provider, ...shape } = viaSupabase;
    expect(provider).toBe('google');
    expect(shape).toEqual(direct);
    expect(shape.sub).toBe('google:109876543210987654321');
    expect(shape.login).toBe(googleHandle('Jane Doe', '109876543210987654321'));
    expect(isGoogleSub(shape.sub) && isGoogleLogin(shape.login)).toBe(true);
  });

  it('reads the Google id from sub, the name from full_name and the picture from avatar_url when that is all there is', () => {
    const google = {
      provider: 'google',
      identity_data: { sub: '42', full_name: 'Zoë Q', avatar_url: 'https://lh3.googleusercontent.com/a/z', email_verified: true },
    };
    expect(memberFromSupabaseUser({ identities: [google] }, 'google')).toEqual({
      provider: 'google',
      sub: 'google:42',
      login: googleHandle('Zoë Q', '42'),
      name: 'Zoë Q',
      avatarUrl: 'https://lh3.googleusercontent.com/a/z',
    });
  });

  it.each([
    ['false', false],
    ['missing', undefined],
    ['a string', 'true'],
  ])('refuses a Google identity whose email_verified is %s', (_label, verified) => {
    const google = { provider: 'google', identity_data: { ...GOOGLE_IDENTITY.identity_data, email_verified: verified } };
    expect(() => memberFromSupabaseUser({ identities: [google, GITHUB_IDENTITY] }, 'google')).toThrow(
      expect.objectContaining({ code: 'supabase_email_unverified' }),
    );
  });

  it('keys a Twitch identity twitch:<id> with a tw. handle from its display name', () => {
    const member = memberFromSupabaseUser({ identities: [TWITCH_IDENTITY] }, 'twitch');
    expect(member).toEqual({
      provider: 'twitch',
      sub: 'twitch:141981764',
      login: twitchHandle('TwitchDev', '141981764'),
      name: 'TwitchDev',
      avatarUrl: 'https://static-cdn.jtvnw.net/jtv_user_pictures/twitchdev.png',
    });
    expect(member.login).toMatch(/^tw\.twitchdev-[0-9a-z]{8}$/);
    expect(isTwitchSub(member.sub) && isTwitchLogin(member.login)).toBe(true);
    expect(isDiscordLogin(member.login) || isGoogleLogin(member.login)).toBe(false);
  });

  it('falls back through a Twitch identity’s names, to `member`, and keeps the handle within 39', () => {
    const plain = { provider: 'twitch', identity_data: { sub: '7', nickname: 'Night Owl', picture: 'https://static-cdn.jtvnw.net/p.png' } };
    const member = memberFromSupabaseUser({ identities: [plain] }, 'twitch');
    expect(member.name).toBe('Night Owl');
    expect(member.login).toMatch(/^tw\.night-owl-[0-9a-z]{8}$/);
    expect(member.avatarUrl).toBe('https://static-cdn.jtvnw.net/p.png');
    expect(twitchHandle(null, '7')).toMatch(/^tw\.member-[0-9a-z]{8}$/);
    const long = twitchHandle('a'.repeat(80), '99999999999');
    expect(long.length).toBe(39);
    expect(isTwitchLogin(long)).toBe(true);
    expect(isTwitchLogin(`${long}x`)).toBe(false);
    expect(discordHandle('a'.repeat(80), '99999999999').length).toBe(39);
    expect(twitchHandle('Ann', '1')).not.toBe(twitchHandle('Ann', '2'));
  });

  it('refuses a Twitch identity whose email is unverified', () => {
    const unverified = { provider: 'twitch', identity_data: { ...TWITCH_IDENTITY.identity_data, email_verified: false } };
    expect(() => memberFromSupabaseUser({ identities: [unverified] }, 'twitch')).toThrow(
      expect.objectContaining({ code: 'supabase_email_unverified' }),
    );
  });

  it('tells the Twitch shapes apart from every other', () => {
    expect(isTwitchSub('twitch:141981764')).toBe(true);
    expect(isTwitchSub('twitch:')).toBe(false);
    expect(isTwitchSub('twitch:abc')).toBe(false);
    expect(isTwitchSub('141981764')).toBe(false);
    expect(isTwitchSub(141981764)).toBe(false);
    expect(isTwitchLogin('tw.twitchdev-0abc1234')).toBe(true);
    expect(isTwitchLogin('tw.TwitchDev')).toBe(false);
    expect(isTwitchLogin('twitchdev')).toBe(false);
    expect(isTwitchLogin('d.twitchdev')).toBe(false);
    expect(isTwitchLogin(null)).toBe(false);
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
    for (const provider of SUPABASE_PROVIDERS) {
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
    ['a supabase attempt naming a provider FORGE doesn’t know', { purpose: 'supabase', provider: 'gitlab' }],
    ['a Google attempt naming twitch', { purpose: 'google', provider: 'twitch' }],
    ['a GitHub sign-in naming a provider', { provider: 'github' }],
    ['a Google attempt naming a provider', { purpose: 'google', provider: 'discord' }],
  ])('refuses %s', async (_label, extra) => {
    await expect(
      sealTransaction({ state: STATE, verifier: VERIFIER, next: '/', ...extra } as never, SECRET, { now: NOW }),
    ).rejects.toThrow(AuthError);
  });
});

describe('Twitch and Supabase Google members in sessions and assertions', () => {
  const TWITCH = { sub: 'twitch:141981764', login: 'tw.twitchdev-0abc1234', name: 'TwitchDev', avatarUrl: null, demo: false };

  it('seals and opens a Twitch member, keyed tw:<id>, and is no GitHub session', async () => {
    const token = await sealSession(TWITCH, SECRET, { now: NOW });
    const session = await openSession(token, [SECRET], { now: NOW + 60 });
    expect(session).toMatchObject(TWITCH);
    expect(memberId(session!)).toBe('tw:141981764');
    expect(isGitHubSession(session!)).toBe(false);
  });

  it('never mixes a Twitch sub with another kind of handle', async () => {
    await expect(sealSession({ ...TWITCH, login: 'octocat' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...TWITCH, login: 'd.twitchdev-0abc1234' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...TWITCH, sub: '141981764' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...TWITCH, sub: 'discord:141981764' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
    await expect(sealSession({ ...TWITCH, demo: true }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
  });

  it('lets a Twitch member call the API, and nobody mixed', async () => {
    await expect(mintApiAssertion({ sub: TWITCH.sub, login: TWITCH.login }, SECRET, { now: NOW })).resolves.toMatch(/^ey/);
    await expect(mintApiAssertion({ sub: TWITCH.sub, login: 'octocat' }, SECRET, { now: NOW })).rejects.toThrow(AuthError);
  });

  it('seals what every way in hands back, each keyed as its own kind', async () => {
    const keys: Readonly<Record<SupabaseProvider, string>> = {
      google: 'go:109876543210987654321',
      discord: 'dc:80351110224678912',
      github: 'gh:583231',
      twitch: 'tw:141981764',
    };
    for (const chosen of SUPABASE_PROVIDERS) {
      const member = memberFromSupabaseUser({ identities: ALL_FOUR }, chosen);
      const token = await sealSession({ sub: member.sub, login: member.login, name: member.name, avatarUrl: member.avatarUrl, demo: false }, SECRET, {
        now: NOW,
      });
      const session = await openSession(token, [SECRET], { now: NOW + 1 });
      expect(memberId(session!)).toBe(keys[chosen]);
      expect(isGitHubSession(session!)).toBe(chosen === 'github');
      await expect(mintApiAssertion(member, SECRET, { now: NOW })).resolves.toMatch(/^ey/);
    }
  });
});
