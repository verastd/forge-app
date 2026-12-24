/**
 * Sign-in settings, read from the environment at call time rather than at
 * module load, so one build serves whatever each server is configured with.
 *
 * Edge-safe on purpose: the middleware imports this module, so it may import
 * nothing but `@forge/auth` and the dependency-free `./api-url` and
 * `./repo-app` (no `@forge/flags`, no `node:` built-ins).
 */
import { MIN_SECRET_LENGTH, resolveSessionKeys, SUPABASE_PROVIDERS, supabaseBaseUrl, testPersonasOn } from '@forge/auth';
import type { SessionKeys, SupabaseProvider } from '@forge/auth';

import { usableApiBase } from './api-url';
import { repoAppSettings } from './repo-app';

/**
 * Whether this server offers the test personas, for rehearsing on staging
 * without anyone's real account: FORGE_TEST_PERSONAS=1 and a tester key
 * (`personaKey`). Unset everywhere else, which refuses persona sessions even
 * if one was sealed.
 */
export function testPersonas(): boolean {
  return testPersonasOn(process.env) && personaKey() !== null;
}

/**
 * FORGE_TEST_PERSONAS_KEY: what a tester types to sign in as a persona, so a
 * stranger who finds a staging address can't (and can't spend the house's
 * key on proposals). Null unless at least MIN_SECRET_LENGTH characters.
 */
export function personaKey(): string | null {
  return strong(process.env.FORGE_TEST_PERSONAS_KEY);
}

/** Production picks the `__Host-` cookies and `Secure`. */
export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function isDevelopment(): boolean {
  return process.env.NODE_ENV === 'development';
}

function strong(secret: string | undefined): string | null {
  return secret !== undefined && secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

// On globalThis, not in a module variable: `next dev` re-evaluates modules as
// it recompiles, and the warning is meant once per process, not per request.
// (The Edge middleware's sandbox has its own global, so it may say it once too.)
const WARNED_SHORT_SECRET = Symbol.for('forge.auth.warnedShortSessionSecret');

/**
 * The keys this server seals and opens sessions with, or null when nobody can
 * sign in. The rules live in `resolveSessionKeys`: only `next dev` with
 * FORGE_SESSION_SECRET unset falls back to the public dev secret, and those
 * keys are practice-only.
 */
export function sessionKeys(): SessionKeys | null {
  const keys = resolveSessionKeys({
    secret: process.env.FORGE_SESSION_SECRET,
    previous: process.env.FORGE_SESSION_SECRET_PREVIOUS,
    development: isDevelopment(),
  });
  if (typeof keys !== 'string') return keys;
  const processState = globalThis as unknown as Record<symbol, boolean | undefined>;
  if (keys === 'too_short' && !processState[WARNED_SHORT_SECRET]) {
    processState[WARNED_SHORT_SECRET] = true;
    console.warn(`FORGE_SESSION_SECRET is set but shorter than ${MIN_SECRET_LENGTH} characters; sign-in is disabled`);
  }
  return null;
}

/**
 * FORGE_PUBLIC_ORIGIN in canonical form (`https://forge.example`), or null
 * unless it is an http(s) URL with no path, query, fragment or credentials.
 * The OAuth redirect_uri, the callback's final redirect and the Origin checks
 * all use it, never the request's Host header.
 */
export function publicOrigin(): string | null {
  const raw = process.env.FORGE_PUBLIC_ORIGIN;
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const http = url.protocol === 'https:' || url.protocol === 'http:';
  const bare = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  return http && bare ? url.origin : null;
}

/**
 * Whether a state-changing request's `Origin` header is our own. Only a
 * development server with FORGE_PUBLIC_ORIGIN unset falls back to the
 * request's own origin; a set but invalid value refuses everything.
 */
export function isTrustedOrigin(origin: string | null, requestOrigin: string): boolean {
  const unset = !process.env.FORGE_PUBLIC_ORIGIN;
  const expected = unset && isDevelopment() ? requestOrigin : publicOrigin();
  return origin !== null && expected !== null && origin === expected;
}

export interface GitHubAppConfig {
  clientId: string;
  clientSecret: string;
  origin: string;
}

/** Everything the GitHub round trip needs, or null if any piece is missing. */
export function githubAppConfig(): GitHubAppConfig | null {
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
  const origin = publicOrigin();
  if (!clientId || !clientSecret || origin === null) return null;
  return { clientId, clientSecret, origin };
}

/**
 * Google sign-in, the second way in beside GitHub: GOOGLE_CLIENT_ID and
 * GOOGLE_CLIENT_SECRET (a Google Cloud OAuth client of type "Web
 * application", its redirect URI `<FORGE_PUBLIC_ORIGIN>/auth/google/callback`),
 * with the public origin. Null when either is unset, which leaves the button
 * off: there is no flag besides (GitHub sign-in's flag still governs both).
 * Server-side only: the secret is used for the code exchange and nothing else.
 */
export function googleConfig(): GitHubAppConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const origin = publicOrigin();
  if (!clientId || !clientSecret || origin === null) return null;
  return { clientId, clientSecret, origin };
}

export interface SupabaseSignInConfig {
  url: string;
  anonKey: string;
  origin: string;
  /** The ways in /signin offers through it, in Multyverz's order (Google, Discord, GitHub, Twitch). Never empty. */
  providers: readonly SupabaseProvider[];
}

/** Multyverz's three ways in, what FORGE offers through Supabase unless told otherwise. */
export const DEFAULT_SUPABASE_PROVIDERS: readonly SupabaseProvider[] = ['google', 'discord', 'github'];

/**
 * FORGE_SUPABASE_PROVIDERS, a comma list of `github`, `discord`, `google`
 * and `twitch` (any case, spaces allowed), as the ways in to offer, in
 * Multyverz's order whatever order it lists them in. Unset or blank means
 * {@link DEFAULT_SUPABASE_PROVIDERS}; unknown names are ignored, so a list of
 * nothing but unknown names offers none.
 */
export function supabaseProviders(raw: string | undefined): readonly SupabaseProvider[] {
  if (raw === undefined || raw.trim() === '') return DEFAULT_SUPABASE_PROVIDERS;
  const named = new Set(raw.split(',').map((name) => name.trim().toLowerCase()));
  return SUPABASE_PROVIDERS.filter((provider) => named.has(provider));
}

/**
 * Sign-in through a Supabase project's Auth (Multyverz's), offering the ways
 * in FORGE_SUPABASE_PROVIDERS names (`supabaseProviders`) from one account:
 * FORGE_SUPABASE_URL (an https project URL, no path) and
 * FORGE_SUPABASE_ANON_KEY (its publishable key, public by design), with the
 * public origin, whose `/auth/supabase/callback` must be on the project's
 * allowed redirect URLs. Null when any piece is missing or unusable, or the
 * list names no provider FORGE knows, which leaves FORGE's own GitHub App and
 * Google sign-in as they were.
 */
export function supabaseConfig(): SupabaseSignInConfig | null {
  const url = supabaseBaseUrl(process.env.FORGE_SUPABASE_URL);
  const anonKey = process.env.FORGE_SUPABASE_ANON_KEY?.trim();
  const origin = publicOrigin();
  const providers = supabaseProviders(process.env.FORGE_SUPABASE_PROVIDERS);
  if (url === null || !anonKey || origin === null || providers.length === 0) return null;
  return { url, anonKey, origin, providers };
}

/**
 * FORGE's OAuth App behind "your copy" and "Send for review" (Phase 7):
 * GITHUB_REPO_CLIENT_ID and GITHUB_REPO_CLIENT_SECRET, with the public origin
 * its callback (`/auth/github/repo/callback`) lives on. Null when any of
 * them is unset or unusable, which switches the feature off: the task page
 * says setting up a copy isn't available yet and works as it did before. No
 * flag besides. Server-side only, like the GitHub App's settings: the secret
 * is used for the code exchange and to revoke each token, and goes nowhere
 * else.
 */
export function githubRepoConfig(): GitHubAppConfig | null {
  return repoAppSettings({
    clientId: process.env.GITHUB_REPO_CLIENT_ID,
    clientSecret: process.env.GITHUB_REPO_CLIENT_SECRET,
    signInClientId: process.env.GITHUB_APP_CLIENT_ID,
    origin: publicOrigin(),
  });
}

/**
 * FORGE_API_ASSERTION_SECRET exactly as stored (the API does not trim it
 * either), or null if too short.
 */
export function apiAssertionSecret(): string | null {
  return strong(process.env.FORGE_API_ASSERTION_SECRET);
}

const WARNED_INSECURE_API = Symbol.for('forge.auth.warnedInsecureApiUrl');

/**
 * Where the BFF forwards to. A server-side setting first, since the API may
 * sit on a private address the browser never sees. Null when that address is
 * not https (plain http only to this computer: `usableApiBase`): pasted keys,
 * the Copilot token and assertions never cross a network in the clear, so
 * callers answer `not_configured` instead, and the server says why once.
 */
export function apiUrl(): string | null {
  const base = usableApiBase(process.env.FORGE_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000');
  const processState = globalThis as unknown as Record<symbol, boolean | undefined>;
  if (base === null && !processState[WARNED_INSECURE_API]) {
    processState[WARNED_INSECURE_API] = true;
    // Never the value itself: it is configuration, and may carry more than a host.
    console.error(
      'FORGE_API_URL is not an https URL (plain http only to localhost, 127.0.0.1 or ::1) without credentials, query or fragment, so FORGE sends nothing to the API',
    );
  }
  return base;
}
