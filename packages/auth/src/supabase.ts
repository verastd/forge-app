/**
 * Sign-in through a Supabase project's Auth (the one Multyverz uses), so one
 * GitHub or Discord account works in both apps. Supabase only brokers the
 * OAuth round trip: FORGE still seals its own session, and nothing here keeps
 * a Supabase or provider token. The callback trades the code for the user,
 * signs that Supabase session out again, and drops it.
 *
 * Who the member is comes from the provider identity Supabase reports, never
 * from its own user id or email:
 * - a GitHub identity signs in exactly as FORGE's own GitHub sign-in does
 *   (the GitHub user id and login), so admins, rosters, claims and every
 *   GitHub-id check keep working, and is preferred when an account has both;
 * - a Discord identity is `discord:<snowflake>` with a `d.` handle, which no
 *   GitHub login can be, so a Discord member can never pass for a GitHub one.
 *
 * The flow is Supabase's PKCE code flow. Supabase's authorize endpoint takes
 * no state of ours, so the S256 verifier sealed in the transaction cookie is
 * what binds the code to this browser: a code started anywhere else can't be
 * exchanged with it.
 */
import { AuthError } from './errors.js';
import { fetchJson, isAvatarUrl, isDisplayName, isGitHubLogin, isGitHubUserId } from './github.js';
import type { FetchLike } from './github.js';

export type SupabaseProvider = 'github' | 'discord';
export const SUPABASE_PROVIDERS: readonly SupabaseProvider[] = ['github', 'discord'];

export function isSupabaseProvider(value: unknown): value is SupabaseProvider {
  return value === 'github' || value === 'discord';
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

/** A member as a FORGE session holds them, from either provider. */
export interface SupabaseMember {
  provider: SupabaseProvider;
  /** A GitHub user id in decimal, or `discord:<id>`. */
  sub: string;
  /** A GitHub login, or `d.<handle>`. */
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
 * @throws AuthError `supabase_email_unverified` when they chose Discord and
 *   its email is unverified.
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
 * A handle for a Discord member: `d.`, their name lower-cased and joined with
 * hyphens (ASCII letters and digits only, cut to fit; `member` when nothing
 * is left), a hyphen and eight base-36 characters from their Discord id, so
 * two members with one name never read as one.
 */
export function discordHandle(name: string | null, id: string): string {
  const slug = (name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/, '');
  const tail = (BigInt(id) % 36n ** 8n).toString(36).padStart(8, '0');
  return `d.${slug === '' ? 'member' : slug}-${tail}`;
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
  const claims = typeof data.custom_claims === 'object' && data.custom_claims !== null ? (data.custom_claims as Record<string, unknown>) : {};
  const name = displayName(claims.global_name) ?? displayName(data.full_name) ?? displayName(data.name);
  return {
    provider: 'discord',
    sub: `discord:${id}`,
    login: discordHandle(name, id),
    name,
    avatarUrl: avatar(data.avatar_url),
  };
}

/**
 * The member a Supabase user signs in as: the identity of the provider they
 * chose, and no other. One Supabase user can link several accounts (Discord,
 * an old GitHub account, Google), so "Continue with Discord" must never sign
 * someone in as whatever GitHub account happens to be linked.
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
    // GitHub's own sign-in never asks about email, so neither does this one.
    if (chosen === 'discord' && record.email_verified === false) {
      unverified = true;
      continue;
    }
    const member = chosen === 'github' ? githubMember(record) : discordMember(record);
    if (member !== null) return member;
  }
  throw new AuthError(unverified ? 'supabase_email_unverified' : 'supabase_user_failed');
}
