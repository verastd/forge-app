/**
 * GET /auth/supabase/callback — where Supabase sends the browser back. Only a
 * `supabase` attempt is taken, and the code is only good with that attempt's
 * PKCE verifier. The member comes from the provider identity (@forge/auth's
 * supabase.ts): a GitHub identity signs in exactly as FORGE's own GitHub
 * sign-in does, a Google one exactly as FORGE's own Google sign-in does, a
 * Discord one as `discord:<id>` with a `d.` handle and a Twitch one as
 * `twitch:<id>` with a `tw.` handle. The Supabase session is signed out
 * again and nothing of it is kept.
 */
import { AuthError, COOKIE, cookieOptions, exchangeSupabaseCode, openTransaction, safeNext } from '@forge/auth';
import type { SupabaseMember, SupabaseProvider } from '@forge/auth';
import { cookies } from 'next/headers';
import { after } from 'next/server';
import type { NextRequest } from 'next/server';

import { isProduction, sessionKeys } from '../../../../lib/auth/config';
import { redirectTo, signInFailed } from '../../../../lib/auth/http';
import type { SignInError } from '../../../../lib/auth/http';
import { postAsUser } from '../../../../lib/bff-forward';
import { setSessionCookie, supabaseSignIn } from '../../../../lib/session';
import { sayHello } from '../../callback/members-hello';

export const dynamic = 'force-dynamic';

/** What /signin says when the chosen account's email isn't verified, by provider. */
const UNVERIFIED: Readonly<Record<SupabaseProvider, SignInError>> = {
  google: 'google_unverified',
  discord: 'supabase_unverified',
  github: 'supabase',
  twitch: 'twitch_unverified',
};

export async function GET(request: NextRequest): Promise<Response> {
  const store = await cookies();
  const prod = isProduction();
  const tx = await openTransaction(store.get(COOKIE.transaction(prod))?.value, sessionKeys()?.open ?? []);
  // One attempt, one use, whatever happens below.
  store.set(COOKIE.transaction(prod), '', { ...cookieOptions('transaction', prod), maxAge: 0 });
  if (tx === null) return signInFailed('expired');
  if (tx.purpose !== 'supabase') return signInFailed('state');

  const params = request.nextUrl.searchParams;
  // The provider's or Supabase's own refusal arrives as `error`, with no code.
  if (params.has('error')) return signInFailed(params.get('error') === 'access_denied' ? 'supabase_denied' : 'supabase');

  const config = await supabaseSignIn();
  // A way in switched off since the attempt started is off for it too.
  if (config === null || !config.providers.includes(tx.provider)) return signInFailed('unavailable');
  const code = params.get('code');
  if (!code) return signInFailed('supabase');

  let member: SupabaseMember;
  try {
    member = await exchangeSupabaseCode({ url: config.url, anonKey: config.anonKey, code, codeVerifier: tx.verifier, provider: tx.provider });
    await setSessionCookie({ sub: member.sub, login: member.login, name: member.name, avatarUrl: member.avatarUrl, demo: false });
  } catch (error) {
    // The code only: messages and requests could carry the code or a token.
    const reason = error instanceof AuthError ? error.code : 'unexpected';
    console.warn(`supabase sign-in callback failed: ${reason}`);
    return signInFailed(reason === 'supabase_email_unverified' ? UNVERIFIED[tx.provider] : 'supabase');
  }

  after(async () => {
    const outcome = await sayHello({ sub: member.sub, login: member.login }, (path, who, timeoutMs) => postAsUser(path, who, {}, timeoutMs));
    if (!outcome.ok) console.warn(`members hello: ${outcome.code}`);
  });

  return redirectTo(new URL(safeNext(tx.next), config.origin).toString());
}
