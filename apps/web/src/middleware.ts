/**
 * Signed-out visitors to account pages, to the Apps lobby and every app
 * under it and to the connector's consent page go to /signin first, and come
 * back afterwards. The new-proposal form is not matched: a visitor writes the
 * proposal first and signs in to send it (NewProposalForm keeps the draft). Edge runtime,
 * so it imports only `next/server`, `@forge/auth` and the Edge-safe
 * `lib/auth/visitor` (no `@forge/flags`, no `node:`). "Signed in" means
 * exactly what `getSession()` means, so a session the pages would refuse
 * never gets past here. The pages' data still goes through the BFF, which
 * checks again.
 *
 * `/apps/:path*` covers `/apps` itself, each app (`/apps/data` and the pages
 * under it) and any unknown `/apps/<x>`, which signs in first and then 404s.
 * The way back is the path and its query, so `/apps?from=data` (an app's
 * "← Lobby" link) comes back as `/apps?from=data`.
 *
 * The connector's proxied paths (`/mcp`, `/.well-known/*`, `/oauth/token`
 * and the rest of CONNECTOR_PATHS in next.config.mjs) and the consent form's
 * handler (`/oauth/authorize/decision`) are deliberately not matched: agents
 * call the former with no cookies, and the handler answers a signed-out POST
 * itself rather than being bounced to /signin.
 */
import { safeNext } from '@forge/auth';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { visitorSession } from './lib/auth/visitor';

/** The consent page. Exactly this path: its form handler lives below it. */
const CONSENT_PATH = '/oauth/authorize';

export const config = {
  // Phase 2 swapped /upland for /apps/data. Every Propose page is open signed
  // out: the floor and each proposal to read, /propose/new to write a draft
  // that is sent after signing in. Then the lobby went behind sign-in with its
  // apps: `/apps/:path*` matches `/apps` too.
  matcher: ['/me/:path*', '/apps/:path*', '/oauth/authorize'],
};

export async function middleware(request: NextRequest): Promise<NextResponse> {
  if ((await visitorSession(request.cookies)) !== null) return NextResponse.next();

  const { pathname, search } = request.nextUrl;
  // `safeNext` refuses a path over 2048 characters. Real consent URLs are
  // about 500 to 600, but one that is longer anyway comes back without its
  // query and says to start again from the agent, rather than the visitor
  // landing on the home page with no idea why.
  const fallback = pathname === CONSENT_PATH ? CONSENT_PATH : '/';
  const query = new URLSearchParams({ next: safeNext(pathname + search, fallback) });
  return NextResponse.redirect(new URL(`/signin?${query.toString()}`, request.url), 307);
}
