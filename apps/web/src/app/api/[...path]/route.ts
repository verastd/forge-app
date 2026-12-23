/**
 * The API's public reads, answered on this origin.
 *
 * The browser reads the flags, the Propose floor and the task board in public
 * straight from `${NEXT_PUBLIC_API_URL}/api/*` (`@forge/flags/react`,
 * `lib/proposals.ts`, `lib/api.ts`). That works when the API has a public
 * address. A deployment whose API is private (staging, where it listens on
 * loopback and only this server can reach it through FORGE_API_URL) points
 * NEXT_PUBLIC_API_URL at this origin instead, and before this route nothing
 * here answered `/api/*`: every flag read was a 404, so every flag read as
 * off, and the floor and the board couldn't load at all.
 *
 * So this route forwards exactly those reads, GET only, to the same path on
 * FORGE_API_URL, as nobody (`identity: 'none'`: the session is never looked
 * at, nothing is minted, no cookie or browser header goes up), under the
 * rules every forward follows (`lib/bff-forward.ts`). Anything not listed is
 * a 404, and only the one paging cursor each list takes is passed on, only as
 * digits (anything else on a listed read is 400 `invalid_request`). Personalized reads and every write still go through `/bff/*`.
 *
 * It answers only when FORGE_API_URL is set and names another origin than the
 * one the browser reads from, so it can never forward to itself. Otherwise it
 * is 503 `not_configured`, which the flag client reads as no answer: every
 * flag off (fail closed), never a guess.
 */
import type { NextRequest } from 'next/server';

import { bffError, forward } from '../../../lib/bff-forward';
import { mirrorConfigured, upstreamFor } from '../../../lib/public-reads';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Context {
  params: Promise<{ path: string[] }>;
}

export async function GET(request: NextRequest, context: Context): Promise<Response> {
  const { path } = await context.params;
  const upstream = upstreamFor(path, request.nextUrl.searchParams);
  if ('error' in upstream) return bffError(upstream.error === 'not_found' ? 404 : 400, upstream.error);
  if (!mirrorConfigured(process.env, request.nextUrl.origin)) return bffError(503, 'not_configured');
  return forward(request, { method: 'GET', upstreamPath: upstream.path, identity: 'none' });
}
