/**
 * Sign-in through a Supabase project's Auth (the one Multyverz uses), so one
 * Google, Discord, GitHub or Twitch account works in both apps. Supabase only brokers the
 * OAuth round trip: FORGE still seals its own session, and nothing here keeps
 * a Supabase or provider token. The callback trades the code for the user,
 * signs that Supabase session out again, and drops it.
 *
 * Who the member is comes from the provider identity Supabase reports, never
 * from its own user id or email:
 * - a GitHub identity signs in exactly as FORGE's own GitHub sign-in does
 *   (the GitHub user id and login), so admins, rosters, claims and every
 *   GitHub-id check keep working;
 * - a Google identity signs in exactly as FORGE's own Google sign-in does
 *   (`google:<Google's sub>` and the `g.` handle from `googleHandle`), so one
 *   person is one member whichever way they came in, and only with a
 *   verified email;
 * - a Discord identity is `discord:<snowflake>` with a `d.` handle, and a
 *   Twitch one `twitch:<id>` with a `tw.` handle. No GitHub login can be
 *   either, so neither can ever pass for a GitHub member.
 *
 * The flow is Supabase's PKCE code flow. Supabase's authorize endpoint takes
 * no state of ours, so the S256 verifier sealed in the transaction cookie is
 * what binds the code to this browser: a code started anywhere else can't be
 * exchanged with it.
 */
import { AuthError } from './errors.js';
import { googleHandle } from './google.js';
import { fetchJson, isAvatarUrl, isDisplayName, isGitHubLogin, isGitHubUserId } from './github.js';
import type { FetchLike } from './github.js';

/** The ways in through Supabase, in the order Multyverz shows them. */
export const SUPABASE_PROVIDERS = ['google', 'discord', 'github', 'twitch'] as const;
export type SupabaseProvider = (typeof SUPABASE_PROVIDERS)[number];

export function isSupabaseProvider(value: unknown): value is SupabaseProvider {
  return typeof value === 'string' && (SUPABASE_PROVIDERS as readonly string[]).includes(value);
}

/** A Discord snowflake: a decimal id (17 to 20 digits today; room for more). */
const DISCORD_ID = /^[0-9]{1,25}$/;
/** A Discord member's session `sub`. */
const DISCORD_SUB = /^discord:[0-9]{1,25}$/;
/** A Discord member's handle: `d.` and up to 37 lower-case letters, digits and hyphens (39 in all, GitHub's limit). */
const DISCORD_LOGIN = /^d\.[a-z0-9](?:[a-z0-9-]{0,36})$/;

export function isDiscordSub(value: unknown): value is string {
  return typeof value === 'string' && DISCORD_SUB.test(value);
}

export function isDiscordLogin(value: unknown): value is string {
  return typeof value === 'string' && DISCORD_LOGIN.test(value);
}

/** A Twitch user id: decimal (up to 10 digits today; room for more). */
const TWITCH_ID = /^[0-9]{1,25}$/;
/** A Twitch member's session `sub`. */
const TWITCH_SUB = /^twitch:[0-9]{1,25}$/;
/** A Twitch member's handle: `tw.` and up to 36 lower-case letters, digits and hyphens (39 in all, GitHub's limit). */
const TWITCH_LOGIN = /^tw\.[a-z0-9](?:[a-z0-9-]{0,35})$/;

export function isTwitchSub(value: unknown): value is string {
  return typeof value === 'string' && TWITCH_SUB.test(value);
}

export function isTwitchLogin(value: unknown): value is string {
  return typeof value === 'string' && TWITCH_LOGIN.test(value);
}

/** Google's `sub`, as the direct Google sign-in reads it. */
const GOOGLE_ID = /^[0-9]{1,40}$/;

/** A member as a FORGE session holds them, from any of the providers. */
export interface SupabaseMember {
  provider: SupabaseProvider;
  /** A GitHub user id in decimal, `google:<id>`, `discord:<id>` or `twitch:<id>`. */
  sub: string;
  /** A GitHub login, or a `g.`, `d.` or `tw.` handle. */
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface SupabaseConfig {
  /** The project URL, e.g. `https://abc.supabase.co`, with no path. */
  url: string;
  /** The project's publishable (anon) key. Public by design. */
  anonKey: string;
}

/** `url` in canonical form (`https://host`), or null unless it is an https URL with no path, query, credentials or fragment. */
export function supabaseBaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const bare = (url.pathname === '/' || url.pathname === '') && !url.search && !url.hash && !url.username && !url.password;
  return url.protocol === 'https:' && bare ? url.origin : null;
}

export interface SupabaseAuthorizeUrlParams {
  url: string;
  provider: SupabaseProvider;
  redirectTo: string;
  codeChallenge: string;
}

/** Supabase's authorize URL for one sign-in attempt: the PKCE code flow, S256, the provider's default scopes. */
export function supabaseAuthorizeUrl({ url, provider, redirectTo, codeChallenge }: SupabaseAuthorizeUrlParams): string {
  const query = new URLSearchParams({
    provider,
    redirect_to: redirectTo,
    code_challenge: codeChallenge,
    code_challenge_method: 's256',
  });
  return `${url}/auth/v1/authorize?${query.toString()}`;
}

export interface SupabaseExchangeParams extends SupabaseConfig {
  code: string;
  codeVerifier: string;
  /** The provider the member chose on FORGE's sign-in page. */
  provider: SupabaseProvider;
  fetchImpl?: FetchLike;
}

/**
 * Trades the callback's `code`, with the PKCE verifier, for the member, then
 * signs that Supabase session out (best effort) so no refresh token outlives
 * the sign-in.
 *
 * @throws AuthError `supabase_exchange_failed` for anything but a 2xx JSON
 *   object with an access token and a user (Supabase's own error text is
 *   never echoed).
 * @throws AuthError `supabase_user_failed` when the user has no identity
 *   FORGE can read for the provider they chose.
 * @throws AuthError `supabase_email_unverified` when they chose Google and
 *   its email is not verified, or Discord or Twitch and it is unverified.
 */
export async function exchangeSupabaseCode({
  url,
  anonKey,
  code,
  codeVerifier,
  provider,
  fetchImpl = globalThis.fetch,
}: SupabaseExchangeParams): Promise<SupabaseMember> {
  if (!code || !codeVerifier) throw new AuthError('supabase_exchange_failed');
  const body = await fetchJson(
    fetchImpl,
    `${url}/auth/v1/token?grant_type=pkce`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', apikey: anonKey },
      body: JSON.stringify({ auth_code: code, code_verifier: codeVerifier }),
    },
    'supabase_exchange_failed',
  );
  const { access_token: accessToken, user } = body;
  if (typeof accessToken !== 'string' || accessToken === '' || typeof user !== 'object' || user === null) {
    throw new AuthError('supabase_exchange_failed');
  }
  try {
    return memberFromSupabaseUser(user, provider);
  } finally {
    await signOutSupabase(url, anonKey, accessToken, fetchImpl);
  }
}

async function signOutSupabase(url: string, anonKey: string, accessToken: string, fetchImpl: FetchLike): Promise<void> {
  try {
    await fetchImpl(`${url}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Best effort: the access token lapses on its own within the hour.
  }
}

type Identity = { provider?: unknown; identity_data?: unknown };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function displayName(value: unknown): string | null {
  const name = text(value);
  return name !== null && isDisplayName(name) ? name : null;
}

function avatar(value: unknown): string | null {
  return typeof value === 'string' && isAvatarUrl(value) ? value : null;
}

/**
 * `prefix`, the name lower-cased and joined with hyphens (ASCII letters and
 * digits only, cut to `room` characters; `member` when nothing is left), a
 * hyphen and eight base-36 characters from the numeric id, so two members
 * with one name never read as one.
 */
function handle(prefix: string, room: number, name: string | null, id: string): string {
  const slug = (name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, room)
    .replace(/-+$/, '');
  const tail = (BigInt(id) % 36n ** 8n).toString(36).padStart(8, '0');
  return `${prefix}${slug === '' ? 'member' : slug}-${tail}`;
}

/** A handle for a Discord member: `d.`, their name's slug and a tail from their Discord id. */
export function discordHandle(name: string | null, id: string): string {
  return handle('d.', 28, name, id);
}

/**
 * A handle for a Twitch member: `tw.`, their name's slug and a tail from
 * their Twitch id. The slug is one shorter than Discord's, so the handle
 * still fits GitHub's 39.
 */
export function twitchHandle(name: string | null, id: string): string {
  return handle('tw.', 27, name, id);
}

function claims(data: Record<string, unknown>): Record<string, unknown> {
  const value = data.custom_claims;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function githubMember(data: Record<string, unknown>): SupabaseMember | null {
  const id = text(data.provider_id) ?? text(data.sub);
  const login = text(data.user_name) ?? text(data.preferred_username);
  if (!isGitHubUserId(id) || !isGitHubLogin(login)) return null;
  return {
    provider: 'github',
    sub: id,
    login,
    name: displayName(data.full_name) ?? displayName(data.name),
    avatarUrl: avatar(data.avatar_url),
  };
}

function discordMember(data: Record<string, unknown>): SupabaseMember | null {
  const id = text(data.provider_id) ?? text(data.sub);
  if (id === null || !DISCORD_ID.test(id)) return null;
  const name = displayName(claims(data).global_name) ?? displayName(data.full_name) ?? displayName(data.name);
  return {
    provider: 'discord',
    sub: `discord:${id}`,
    login: discordHandle(name, id),
    name,
    avatarUrl: avatar(data.avatar_url),
  };
}

/** The same sub, handle, name and picture as the direct Google sign-in gives the same account. */
function googleMember(data: Record<string, unknown>): SupabaseMember | null {
  const id = text(data.provider_id) ?? text(data.sub);
  if (id === null || !GOOGLE_ID.test(id)) return null;
  const name = displayName(data.name) ?? displayName(data.full_name);
  return {
    provider: 'google',
    sub: `google:${id}`,
    login: googleHandle(name, id),
    name,
    avatarUrl: avatar(data.picture) ?? avatar(data.avatar_url),
  };
}

function twitchMember(data: Record<string, unknown>): SupabaseMember | null {
  const id = text(data.provider_id) ?? text(data.sub);
  if (id === null || !TWITCH_ID.test(id)) return null;
  const name =
    displayName(claims(data).display_name) ?? displayName(data.full_name) ?? displayName(data.name) ?? displayName(data.nickname);
  return {
    provider: 'twitch',
    sub: `twitch:${id}`,
    login: twitchHandle(name, id),
    name,
    avatarUrl: avatar(data.avatar_url) ?? avatar(data.picture),
  };
}

const READERS: Readonly<Record<SupabaseProvider, (data: Record<string, unknown>) => SupabaseMember | null>> = {
  google: googleMember,
  discord: discordMember,
  github: githubMember,
  twitch: twitchMember,
};

/**
 * Whether this identity's email rules it out. Google's must be verified, as
 * the direct Google sign-in insists; Discord's and Twitch's only must not be
 * reported unverified. GitHub's own sign-in never asks about email, so
 * neither does this one.
 */
function emailRefused(provider: SupabaseProvider, data: Record<string, unknown>): boolean {
  if (provider === 'google') return data.email_verified !== true;
  if (provider === 'github') return false;
  return data.email_verified === false;
}

/**
 * The member a Supabase user signs in as: the identity of the provider they
 * chose, and no other. One Supabase user can link several accounts (Discord,
 * an old GitHub account, Google, Twitch), so "Continue with Discord" must
 * never sign someone in as whatever GitHub account happens to be linked.
 *
 * @throws AuthError `supabase_user_failed` or `supabase_email_unverified`.
 */
export function memberFromSupabaseUser(user: unknown, chosen: SupabaseProvider): SupabaseMember {
  const identities = (user as { identities?: unknown }).identities;
  const list: Identity[] = Array.isArray(identities) ? (identities as Identity[]) : [];
  let unverified = false;
  for (const identity of list) {
    if (identity.provider !== chosen) continue;
    const data = identity.identity_data;
    if (typeof data !== 'object' || data === null) continue;
    const record = data as Record<string, unknown>;
    if (emailRefused(chosen, record)) {
      unverified = true;
      continue;
    }
    const member = READERS[chosen](record);
    if (member !== null) return member;
  }
  throw new AuthError(unverified ? 'supabase_email_unverified' : 'supabase_user_failed');
}
