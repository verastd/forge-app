/**
 * GET /auth/supabase?provider=google|discord|github|twitch&next=: starts one sign-in
 * through Multyverz's Supabase project: a fresh PKCE pair sealed into the
 * short-lived transaction cookie (as a `supabase` attempt, which only
 * /auth/supabase/callback opens), then off to Supabase, which sends the
 * browser on to the provider. Without Supabase configured, sign-in off, or
 * a provider this server doesn't offer (FORGE_SUPABASE_PROVIDERS), it goes
 * back to /signin.
 */
import { COOKIE, cookieOptions, createPkcePair, isSupabaseProvider, randomToken, safeNext, sealTransaction, supabaseAuthorizeUrl } from '@forge/auth';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';

import { isProduction, sessionKeys } from '../../../lib/auth/config';
import { redirectTo, signInFailed } from '../../../lib/auth/http';
import { supabaseSignIn } from '../../../lib/session';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<Response> {
  const config = await supabaseSignIn();
  const keys = sessionKeys();
  if (config === null || keys === null) return signInFailed('unavailable');
  const provider = request.nextUrl.searchParams.get('provider');
  if (!isSupabaseProvider(provider) || !config.providers.includes(provider)) return signInFailed('unavailable');

  // Supabase carries no state of ours; the verifier is what ties the code to
  // this browser. The state is sealed anyway, so the attempt reads like every other.
  const { verifier, challenge } = await createPkcePair();
  const next = safeNext(request.nextUrl.searchParams.get('next'));
  const prod = isProduction();
  (await cookies()).set(
    COOKIE.transaction(prod),
    await sealTransaction({ state: randomToken(), verifier, next, purpose: 'supabase', provider }, keys.seal),
    cookieOptions('transaction', prod),
  );

  return redirectTo(
    supabaseAuthorizeUrl({
      url: config.url,
      provider,
      redirectTo: `${config.origin}/auth/supabase/callback`,
      codeChallenge: challenge,
    }),
    302,
  );
}
